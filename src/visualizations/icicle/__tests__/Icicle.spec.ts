import * as d3 from "d3";
import { sleep } from "../../../test/TestUtils";
import TestConsts from "./../../../test/TestConsts";
import { createTestDom } from "../../../test/TestDom";
import IcicleSettings, { IcicleCellInfo } from "./../IcicleSettings";
import Icicle from "./../Icicle";
import DataNode, { DataNodeLike } from "./../../../DataNode";
import HostUtilities from "./../../../utilities/HostUtilities";
import Treemap from "./../../treemap/Treemap";
import { describe, it, expect, beforeAll, afterAll } from "vitest";

import puppeteer from "puppeteer";
import taxonomyObject from "../../../test/resources/taxonomy.json";

const ranks = ["SUPERKINGDOM", "KINGDOM", "PHYLUM", "CLASS", "ORDER", "FAMILY", "GENUS", "SPECIES"];

/**
 * Runs the timers of d3 and the pending tasks until the transitions (which take no time in these tests) are done.
 */
async function settle() {
    for (let i = 0; i < 4; i++) {
        await sleep(0);
        d3.timerFlush();
    }
}

/**
 * A tree whose levels come from the names of its nodes (see `byName`).
 */
const leaf = (name: string, count: number, id?: number): DataNodeLike =>
    ({ name, count, selfCount: count, ...(id === undefined ? {} : { id }) });
const node = (name: string, children: DataNodeLike[], id?: number): DataNodeLike => ({
    name,
    count: children.reduce((total, c) => total + c.count, 0),
    selfCount: 0,
    children,
    ...(id === undefined ? {} : { id })
});
const byName = (levels: Record<string, number>) => (d: d3.HierarchyNode<DataNode>) => levels[d.data.name] ?? -1;

describe("Icicle", () => {
    let browser: any;

    async function createIcicle(settings: IcicleSettings, data: DataNodeLike = taxonomyObject) {
        const jsDom = createTestDom();
        const element = jsDom.window.document.getElementById("visualization")!;

        settings.width = 800;
        settings.height = 500;
        settings.animationDuration = 0;

        const icicle = new Icicle(element, data, settings);
        await settle();
        return { icicle, element, jsDom };
    }

    function cellsOf(element: HTMLElement): SVGGElement[] {
        return Array.from(element.querySelectorAll<SVGGElement>("g.cell"));
    }

    const data = (g: Element): any => (g as any).__data__;
    const num = (element: Element, attribute: string) => Number(element.getAttribute(attribute));
    const hasCell = (element: HTMLElement, name: string) => cellsOf(element).some(g => data(g).node.name === name);
    const headersOf = (element: HTMLElement) =>
        Array.from(element.querySelectorAll("g.header text")).map(t => t.textContent);
    const labelOf = (g: Element) => g.querySelector("text.label")!.textContent;
    const secondaryOf = (g: Element) => g.querySelector("text.secondary-label")!.textContent;

    function cellNamed(element: HTMLElement, name: string): SVGGElement {
        const cell = cellsOf(element).find(g => data(g).node.name === name);
        expect(cell).toBeDefined();
        return cell!;
    }

    function dispatch(target: Element, type: string) {
        const view = target.ownerDocument.defaultView!;
        target.dispatchEvent(new view.MouseEvent(type, { bubbles: true, cancelable: true }));
    }

    function key(target: Element, name: string) {
        const view = target.ownerDocument.defaultView!;
        target.dispatchEvent(new view.KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true }));
    }

    async function makeScreenshot(jsDom: ReturnType<typeof createTestDom>): Promise<any> {
        const page = await browser.newPage();
        page.setViewport({ width: 900, height: 600 });
        await page.setContent(jsDom.serialize());
        return page.screenshot();
    }

    function rankSettings(): IcicleSettings {
        const settings = new IcicleSettings();
        settings.levelNames = ranks;
        settings.getLevel = d => ranks.indexOf(d.data.extra.rank.toUpperCase());
        return settings;
    }

    beforeAll(async() => {
        browser = await puppeteer.launch();
    });

    describe("rendering", () => {
        it("should render an icicle with default settings", async() => {
            const { jsDom } = await createIcicle(new IcicleSettings());
            expect(await makeScreenshot(jsDom)).toMatchImageSnapshot(TestConsts.resolveImageSnapshotFolder(__filename));
        });

        it("should render ranks as levels with headers", async() => {
            const { jsDom, element } = await createIcicle(rankSettings());
            expect(await makeScreenshot(jsDom)).toMatchImageSnapshot(TestConsts.resolveImageSnapshotFolder(__filename));

            // Bacteria has no kingdom below it: its cell ends at its own column, and the kingdom column, which
            // Metazoa starts in, is empty beside it.
            const rect = (name: string) => cellNamed(element, name).querySelector("rect.main")!;
            const right = (r: Element) => num(r, "x") + num(r, "width");
            expect(right(rect("Bacteria"))).toBeLessThan(num(rect("Metazoa"), "x"));
            expect(right(rect("Eukaryota"))).toBeLessThan(num(rect("Metazoa"), "x"));
            // The root has no rank in the list, so it gets no cell.
            expect(hasCell(element, "root")).toBe(false);
            expect(element.querySelector("rect.bridge")).toBeNull();
            expect(headersOf(element)).toContain("PHYLUM");
        });

        it("should render the skipped levels as bridges in the color of the parent", async() => {
            const settings = rankSettings();
            settings.skippedLevels = "bridge";
            const { jsDom, element } = await createIcicle(settings);
            expect(await makeScreenshot(jsDom)).toMatchImageSnapshot(TestConsts.resolveImageSnapshotFolder(__filename));

            // Bacteria has no kingdom below it, so its cell covers the kingdom column, which Metazoa starts in.
            const rect = (name: string) => cellNamed(element, name).querySelector("rect.main")!;
            const right = (r: Element) => num(r, "x") + num(r, "width");
            expect(right(rect("Bacteria"))).toBeGreaterThan(right(rect("Metazoa")) - 2);
            expect(element.querySelector("g.cell rect.bridge")).not.toBeNull();
        });

        it("should draw nothing in the skipped levels, so that they take no pointer events", async() => {
            const settings = rankSettings();
            settings.cellGap = 2;
            const { element } = await createIcicle(settings);

            expect(element.querySelector("rect.bridge")).toBeNull();
            expect(element.querySelectorAll("g.cell > g.shape > rect").length).toEqual(cellsOf(element).length);

            // The species of Lachnospiraceae without a genus skip the genus column: no rect is drawn in that column
            // along their extent, so the background shows there and gets no hover, tooltip or click.
            const family = data(cellNamed(element, "Lachnospiraceae"));
            const below = cellsOf(element)
                .filter(g => data(g).parent?.kind === "unit" && data(g).parent.parent === family);
            expect(below.length).toBeGreaterThan(0);
            const genus = cellsOf(element).find(g => data(g).parent === family && data(g).kind === "node")!;
            const x = num(genus.querySelector("rect.main")!, "x") + 1;
            const member = below[0].querySelector("rect.main")!;
            const y = num(member, "y") + num(member, "height") / 2;
            const hit = Array.from(element.querySelectorAll("svg rect")).filter(r => r.closest("g.cell")
                && num(r, "x") <= x && x <= num(r, "x") + num(r, "width")
                && num(r, "y") <= y && y <= num(r, "y") + num(r, "height"));
            expect(hit).toEqual([]);
        });

        it("should set the paint on the elements, so that the SVG renders the same without the stylesheet", async() => {
            const { element } = await createIcicle(rankSettings());

            const header = element.querySelector<SVGGElement>("g.header")!;
            const background = header.querySelector<SVGRectElement>("rect")!;
            const title = header.querySelector<SVGTextElement>("text")!;
            expect(background.style.fill).not.toEqual("");
            expect(title.style.fill).not.toEqual("");
            expect(title.style.fontWeight).toEqual("600");
            expect(title.style.fontSize).not.toEqual("");

            const cell = cellsOf(element)[0];
            expect(cell.querySelector<SVGRectElement>("rect.main")!.style.fill).not.toEqual("");
            expect(cell.querySelector<SVGTextElement>("text.label")!.style.fill).not.toEqual("");
            expect(element.querySelector("svg")!.style.fontFamily).not.toEqual("");
            expect(element.querySelector("svg style")).toBeNull();
        });

        it("should render the levels from top to bottom in the vertical orientation", async() => {
            const settings = rankSettings();
            settings.orientation = "vertical";
            const { jsDom } = await createIcicle(settings);
            expect(await makeScreenshot(jsDom)).toMatchImageSnapshot(TestConsts.resolveImageSnapshotFolder(__filename));
        });

        it("should render named children at a minimum size", async() => {
            const settings = rankSettings();
            settings.minNodeSize = 18;
            settings.groupMaxChildren = 4;
            const { jsDom } = await createIcicle(settings);
            expect(await makeScreenshot(jsDom)).toMatchImageSnapshot(TestConsts.resolveImageSnapshotFolder(__filename));
        });

        it("should size a column after labels that are drawn only", async() => {
            const settings = new IcicleSettings();
            settings.cellGap = 2;
            settings.enableLabelWidths = true;

            // 286 of 10000 is 14.3 pixels before the gap and 13.3 pixels drawn at the edge: too small for its label.
            const long = "Thermoanaerobacterales Family III. Incertae Sedis, with an even longer name";
            const { element } = await createIcicle(settings, node("root", [leaf("Big", 9714), leaf(long, 286)]));

            expect(labelOf(cellNamed(element, long))).toEqual("");
            // Both columns hold only short labels, so they get the same width.
            const width = (name: string) => num(cellNamed(element, name).querySelector("rect")!, "width");
            expect(width("Big")).toBeCloseTo(width("root"), 0);
        });

        for (const orientation of ["horizontal", "vertical"] as const) {
            it(`should draw a unit as one rounded bridge inside the group of its parent, ${orientation}`, async() => {
                const settings = rankSettings();
                settings.skippedLevels = "bridge";
                settings.orientation = orientation;
                settings.cellGap = 3;
                settings.cornerRadius = 4;
                const { element } = await createIcicle(settings);

                const bridges = Array.from(element.querySelectorAll("g.cell > g.shape > rect.bridge"));
                expect(bridges.length).toBeGreaterThan(0);
                const [start, size] = orientation === "horizontal" ? ["x", "width"] : ["y", "height"];
                let joined = 0;
                for (const bridge of bridges) {
                    const main = bridge.closest("g.cell")!.querySelector("rect.main")!;
                    const side = Math.min(num(bridge, "width"), num(bridge, "height"));
                    if (side >= 4) {
                        expect(num(bridge, "rx")).toBeGreaterThan(0);
                    }
                    expect(num(bridge, "rx")).toBeLessThanOrEqual(side / 4 + 1e-9);
                    // A bridge that joins the cell itself starts inside it, far enough to cover both corners.
                    const mainEnd = num(main, start) + num(main, size);
                    if (num(bridge, start) > mainEnd + 1e-6) {
                        continue;
                    }
                    expect(num(bridge, start)).toBeGreaterThanOrEqual(num(main, start) - 1e-6);
                    const overlap = mainEnd - num(bridge, start);
                    const corners = Math.min(num(main, "rx") + num(bridge, "rx"), num(main, size));
                    expect(overlap).toBeGreaterThan(corners - 1e-6);
                    joined++;
                }
                expect(joined).toBeGreaterThan(0);
            });
        }

        it("should treat the bridge and its parent as one shape for hover, tooltip and click", async() => {
            const events: string[] = [];
            const settings = rankSettings();
            settings.skippedLevels = "bridge";
            settings.mouseIn = (d: DataNode) => events.push(`in ${d.name}`);
            settings.clickCallback = (d: DataNode) => events.push(`click ${d.name}`);
            const { element } = await createIcicle(settings);

            const bridge = element.querySelector("g.cell rect.bridge")!;
            const group = bridge.closest("g.cell")!;
            const parent = labelOf(group)!;
            dispatch(bridge, "mouseover");
            expect(group.classList.contains("on-path")).toBe(true);
            expect(element.ownerDocument.querySelector(".tip")!.textContent).toContain(parent);

            dispatch(bridge, "click");
            expect(events).toEqual([`in ${parent}`, `click ${parent}`]);
            expect(bridge.getAttribute("tabindex")).toBeNull();
        });

        it("should keep thin cells visible and square with a wide gap and a large radius", async() => {
            const settings = new IcicleSettings();
            settings.cellGap = 3;
            settings.cornerRadius = 12;
            const { element } = await createIcicle(settings);

            const rects = Array.from(element.querySelectorAll("g.cell rect"));
            const sides = rects.map(r => Math.min(num(r, "width"), num(r, "height")));
            expect(sides.some(side => side < 3)).toBe(true);
            sides.forEach((side, i) => {
                expect(side).toBeGreaterThan(0);
                expect(num(rects[i], "rx")).toBeLessThanOrEqual(side / 4 + 1e-9);
                if (side < 4) {
                    expect(num(rects[i], "rx")).toEqual(0);
                }
            });
        });

        it("should keep the default for the sides of the padding that are not given", async() => {
            const settings = new IcicleSettings();
            settings.padding = { top: 10 } as any;
            const { element } = await createIcicle(settings);

            const root = cellNamed(element, "root").querySelector("rect")!;
            expect(num(root, "y")).toBeGreaterThanOrEqual(10);
            expect(num(root, "x")).toBeLessThan(2);
            expect(Number.isNaN(num(root, "height"))).toBe(false);
        });

        describe("edges", () => {
            type Box = { x0: number, y0: number, x1: number, y1: number };
            const boxOf = (r: Element): Box => ({
                x0: num(r, "x"), y0: num(r, "y"), x1: num(r, "x") + num(r, "width"), y1: num(r, "y") + num(r, "height")
            });
            const drawnBoxes = (element: HTMLElement, selector: string) =>
                Array.from(element.querySelectorAll(selector)).map(boxOf);
            // The headers and cells together span exactly the given bounds.
            const expectSpan = (element: HTMLElement, x0: number, y0: number, x1: number, y1: number) => {
                const boxes = drawnBoxes(element, "g.header rect, g.cell rect");
                expect(Math.min(...boxes.map(b => b.x0))).toBeCloseTo(x0, 2);
                expect(Math.min(...boxes.map(b => b.y0))).toBeCloseTo(y0, 2);
                expect(Math.max(...boxes.map(b => b.x1))).toBeCloseTo(x1, 2);
                expect(Math.max(...boxes.map(b => b.y1))).toBeCloseTo(y1, 2);
            };
            const levels = { root: 0, A: 1, B: 1, a1: 2, a2: 2, b1: 2, b2: 2 };
            const tree = node("root", [
                node("A", [leaf("a1", 30), leaf("a2", 20)]),
                node("B", [leaf("b1", 25), leaf("b2", 25)])
            ]);

            for (const orientation of ["horizontal", "vertical"] as const) {
                for (const gap of [2, 4]) {
                    it(`should reach the edges of the area with a gap of ${gap}, ${orientation}`, async() => {
                        for (const headers of [true, false]) {
                            const settings = headers ? rankSettings() : new IcicleSettings();
                            settings.orientation = orientation;
                            settings.cellGap = gap;
                            const { element } = await createIcicle(settings);
                            expectSpan(element, 0, 0, 800, 500);
                        }
                    });

                    it(`should keep a gap of ${gap} between neighbours, ${orientation}`, async() => {
                        const settings = new IcicleSettings();
                        settings.orientation = orientation;
                        settings.cellGap = gap;
                        settings.levelNames = ["Zero", "One", "Two"];
                        settings.getLevel = byName(levels);
                        const { element } = await createIcicle(settings, tree);

                        const boxes = drawnBoxes(element, "g.header rect, g.cell rect.main");
                        expect(boxes.length).toEqual(10);
                        const overlaps = (a0: number, a1: number, b0: number, b1: number) =>
                            Math.min(a1, b1) > Math.max(a0, b0);
                        // Every right and bottom side away from the edge of the area faces its nearest neighbour at
                        // exactly the gap.
                        for (const a of boxes) {
                            if (a.x1 < 800 - 0.01) {
                                const right = boxes.filter(b => overlaps(a.y0, a.y1, b.y0, b.y1) && b.x0 > a.x1 - 1e-6);
                                expect(Math.min(...right.map(b => b.x0 - a.x1))).toBeCloseTo(gap, 2);
                            }
                            if (a.y1 < 500 - 0.01) {
                                const below = boxes.filter(b => overlaps(a.x0, a.x1, b.x0, b.x1) && b.y0 > a.y1 - 1e-6);
                                expect(Math.min(...below.map(b => b.y0 - a.y1))).toBeCloseTo(gap, 2);
                            }
                        }
                    });
                }
            }

            for (const orientation of ["horizontal", "vertical"] as const) {
                it(`should reach the edges with cut-off levels, after a zoom and in an expanded group, ${orientation}`,
                    async() => {
                        const settings = new IcicleSettings();
                        settings.levelNames = ["root", ...ranks];
                        settings.orientation = orientation;
                        settings.cellGap = 2;
                        settings.minLevelSize = 120;
                        settings.groupMaxChildren = 3;
                        const { element } = await createIcicle(settings);
                        const expectFlush = () => expectSpan(element, 0, 0, 800, 500);

                        expect(element.querySelector("path.level-mark")).not.toBeNull();
                        expectFlush();

                        dispatch(cellNamed(element, "Bacteria"), "click");
                        await settle();
                        expectFlush();

                        const other = element.querySelector<SVGGElement>("g.cell.other");
                        expect(other).not.toBeNull();
                        dispatch(other!, "click");
                        await settle();
                        expect(cellsOf(element).some(g => data(g).expandedGroup)).toBe(true);
                        expectFlush();
                    });
            }

            it("should keep the padding as space around the area", async() => {
                const settings = rankSettings();
                settings.cellGap = 2;
                settings.padding = { top: 10, right: 20, bottom: 30, left: 40 };
                const { element } = await createIcicle(settings);
                expectSpan(element, 40, 10, 780, 470);
            });
        });

        it("should give named children the minimum size in the vertical orientation, and mark the group", async() => {
            const settings = new IcicleSettings();
            settings.orientation = "vertical";
            settings.minNodeSize = 18;
            settings.groupMaxChildren = 3;
            settings.cellGap = 0;
            const infos: IcicleCellInfo[] = [];
            settings.mouseIn = (_d: DataNode, _p, info: IcicleCellInfo) => infos.push(info);
            const { element } = await createIcicle(settings);

            // Along the count axis, which is the width in the vertical orientation.
            const enlarged = cellsOf(element).filter(g => data(g).kind === "node" && data(g).scale > 1 + 1e-9);
            expect(enlarged.length).toBeGreaterThan(0);
            enlarged.forEach(g => expect(num(g.querySelector("rect.main")!, "width")).toBeCloseTo(18, 6));

            const marked = cellsOf(element).filter(g => g.querySelector("path.scale-mark"));
            expect(marked.length).toBeGreaterThan(0);
            marked.forEach(g => expect(g.classList.contains("other")).toBe(true));
            dispatch(marked[0], "mouseover");
            expect(infos[0].notToScale).toBe(true);
            expect(element.ownerDocument.querySelector(".tip")!.textContent).toContain("not to scale");
        });

        it("should color the branches from the palette, lighter with depth, through getColor", async() => {
            const settings = new IcicleSettings();
            settings.colorPalette = ["#cc0000"];
            const given: Map<string, string> = new Map();
            settings.getColor = (d: DataNode, color: string) => {
                given.set(d.name, color);
                return d.name === "Eukaryota" ? "#123456" : color;
            };
            const { element } = await createIcicle(settings);

            const fill = (name: string) => cellNamed(element, name).querySelector("rect.main")!.getAttribute("style");
            expect(fill("Eukaryota")).toContain("rgb(18, 52, 86)");
            const bacteria = d3.rgb(given.get("Bacteria")!);
            const metazoa = d3.rgb(given.get("Metazoa")!);
            // Red, mixed with white: deeper cells are lighter.
            expect(bacteria.r).toBeGreaterThan(bacteria.g);
            expect(metazoa.g).toBeGreaterThan(bacteria.g);
            expect(given.get("root")).not.toEqual(given.get("Bacteria"));
        });

        it("should draw the labels that getLabel and getSecondaryLabel give", async() => {
            const settings = new IcicleSettings();
            settings.getLabel = (d: DataNode, info: IcicleCellInfo) => `${d.name} (${info.depth})`;
            settings.getSecondaryLabel = () => "";
            const { element } = await createIcicle(settings, node("r", [leaf("a", 2), leaf("b", 1)]));

            expect(labelOf(cellNamed(element, "a"))).toEqual("a (1)");
            expect(secondaryOf(cellNamed(element, "a"))).toEqual("");
            expect(cellNamed(element, "a").getAttribute("aria-label")).toEqual("a (1), ");
        });

        it("should show no more levels than `levels` from the root", async() => {
            const shown: number[][] = [];
            const settings = new IcicleSettings();
            settings.levels = 2;
            settings.visibleLevelsCallback = (visible: number[]) => shown.push(visible);
            const { element, icicle } = await createIcicle(settings);

            expect(shown[0]).toEqual([0, 1]);
            expect(hasCell(element, "Metazoa")).toBe(false);
            icicle.reroot(2759);
            await settle();
            expect(shown[1]).toEqual([1, 2]);
        });
    });

    describe("tooltip", () => {
        it("should write the default tooltip in the font of the settings, read when the tooltip is shown", async() => {
            const settings = new IcicleSettings();
            settings.font = "Courier, monospace";
            const { element } = await createIcicle(settings);

            const cell = cellsOf(element)[0];
            dispatch(cell, "mouseover");
            expect(element.ownerDocument.querySelector(".tip")!.innerHTML).toContain("font-family: Courier, monospace;");
            dispatch(cell, "mouseout");

            settings.font = "Georgia, serif";
            dispatch(cell, "mouseover");
            expect(element.ownerDocument.querySelector(".tip")!.innerHTML).toContain("font-family: Georgia, serif;");
        });
    });

    describe("data", () => {
        it("should keep an id of 0", async() => {
            const clicked: number[] = [];
            const settings = new IcicleSettings();
            settings.clickCallback = (d: DataNode) => clicked.push(d.id);
            const { element } = await createIcicle(settings, node("root", [leaf("x", 6, 7), leaf("y", 4, 8)], 0));

            dispatch(cellNamed(element, "root"), "click");
            expect(clicked).toEqual([0]);
        });

        it("should round levels, so that a fractional level gets a column", async() => {
            const shown: number[][] = [];
            const settings = new IcicleSettings();
            settings.getLevel = d => d.depth * 1.1;
            settings.visibleLevelsCallback = (visible: number[]) => shown.push(visible);
            await createIcicle(settings);

            const depths = new Set(d3.hierarchy(taxonomyObject as any).descendants().map(d => d.depth));
            expect(shown[0]).toEqual(Array.from(depths).map(d => Math.round(d * 1.1)).sort((a, b) => a - b));
        });
    });

    describe("teardown", () => {
        it("should leave an element that another visualization took over alone", async() => {
            const { element, icicle } = await createIcicle(new IcicleSettings());

            new Treemap(element, taxonomyObject, { width: 400, height: 300 } as any);
            const before = element.innerHTML;
            icicle.destroy();
            expect(element.innerHTML).toEqual(before);
            expect(element.classList.contains("treemap")).toBe(true);
        });

        it("should remove what it drew and its class, and do nothing when destroyed again", async() => {
            const { element, icicle } = await createIcicle(new IcicleSettings());

            icicle.destroy();
            expect(element.querySelector("svg")).toBeNull();
            expect(element.classList.contains("icicle")).toBe(false);
            expect(() => icicle.destroy()).not.toThrow();
        });
    });

    describe("interaction", () => {
        it("should zoom into a clicked cell and back out, passing the node and its info", async() => {
            const roots: [string, IcicleCellInfo][] = [];
            const clicks: string[] = [];
            const settings = new IcicleSettings();
            settings.rerootCallback = (d: DataNode, info: IcicleCellInfo) => roots.push([d.name, info]);
            settings.clickCallback = (d: DataNode) => clicks.push(d.name);
            const { element, icicle } = await createIcicle(settings);
            expect(roots.map(r => r[0])).toEqual(["root"]);

            dispatch(cellNamed(element, "Bacteria"), "click");
            await settle();
            expect(clicks).toEqual(["Bacteria"]);
            expect(roots[1][0]).toEqual("Bacteria");
            expect(roots[1][1]).toMatchObject({ kind: "node", grouped: [], depth: 1, branch: 0 });
            expect(roots[1][1].parent!.name).toEqual("root");
            expect(hasCell(element, "Eukaryota")).toBe(false);

            dispatch(cellNamed(element, "Bacteria"), "click");
            await settle();
            expect(roots.map(r => r[0])).toEqual(["root", "Bacteria", "root"]);

            // Eukaryota by id, and back with reset, which does not call the callback.
            icicle.reroot(2759);
            await settle();
            expect(hasCell(element, "Bacteria")).toBe(false);
            icicle.reset();
            await settle();
            expect(hasCell(element, "Bacteria")).toBe(true);
            expect(roots.map(r => r[0])).toEqual(["root", "Bacteria", "root", "Eukaryota"]);
        });

        it("should mark the path to the hovered cell and pass the info to the mouse callbacks", async() => {
            const events: string[] = [];
            const settings = new IcicleSettings();
            settings.mouseIn = (d: DataNode, _p, info: IcicleCellInfo) => events.push(`in ${d.name} ${info.depth}`);
            settings.mouseMove = (d: DataNode, _p, info: IcicleCellInfo) =>
                events.push(`move ${d.name} ${info.branch}`);
            settings.mouseOut = (d: DataNode, info: IcicleCellInfo) => events.push(`out ${d.name} ${info.kind}`);
            const { element } = await createIcicle(settings);

            dispatch(cellNamed(element, "Metazoa"), "mouseover");
            const onPath = cellsOf(element).filter(g => g.classList.contains("on-path")).map(g => data(g).node.name);
            expect(onPath.sort()).toEqual(["Eukaryota", "Metazoa", "root"]);

            dispatch(cellNamed(element, "Metazoa"), "mousemove");
            dispatch(cellNamed(element, "Metazoa"), "mouseout");
            expect(cellsOf(element).filter(g => g.classList.contains("on-path"))).toHaveLength(0);
            expect(events).toEqual(["in Metazoa 2", "move Metazoa 1", "out Metazoa node"]);
        });

        it("should expand a group below the cell of its parent, describe it in the info, and go back up", async() => {
            const roots: [DataNode, IcicleCellInfo][] = [];
            const events: [string, DataNode, IcicleCellInfo][] = [];
            const settings = new IcicleSettings();
            settings.groupMaxChildren = 2;
            settings.otherLabel = "the rest";
            settings.rerootCallback = (d: DataNode, info: IcicleCellInfo) => roots.push([d, info]);
            settings.mouseIn = (d: DataNode, _p, info: IcicleCellInfo) => events.push(["in", d, info]);
            settings.clickCallback = (d: DataNode, info: IcicleCellInfo) => events.push(["click", d, info]);
            const { element } = await createIcicle(settings);

            const other = cellsOf(element)
                .find(g => data(g).kind === "other" && data(g).node.children[0].name === "Negativicutes")!;
            const before = cellNamed(element, "Firmicutes");
            dispatch(other, "click");
            await settle();

            // The new root is the group.
            const [group, info] = roots[1];
            expect(group).toMatchObject({ name: "the rest", id: -1, extra: {} });
            expect(info).toMatchObject({ kind: "other", expandedGroup: null });
            expect(info.grouped.map(n => n.name)).toContain("Negativicutes");
            expect(info.parent!.name).toEqual("Firmicutes");
            expect(settings.getTooltipText(group, info)).toEqual(`${info.grouped.length} nodes, ${group.count} hits`);

            // The root cell stands for Firmicutes, in the same element; the other phyla are gone.
            const root = cellNamed(element, "Firmicutes");
            const firmicutes = info.parent!;
            expect(root).toBe(before);
            expect(hasCell(element, "Clostridia")).toBe(false);
            const part = `${group.count.toLocaleString("en-US")} of ${firmicutes.count.toLocaleString("en-US")}`;
            expect(labelOf(root)).toEqual("Firmicutes");
            expect(secondaryOf(root)).toEqual(part);
            expect(root.getAttribute("aria-label"))
                .toEqual(`Firmicutes, ${part}, the rest: ${info.grouped.length} nodes`);

            // Hovering it shows the parent, says it is an expanded group, and gives the parent with the group.
            events.length = 0;
            dispatch(root, "mouseover");
            const tip = element.ownerDocument.querySelector(".tip")!.textContent!;
            expect(tip).toContain("Firmicutes");
            expect(tip).toContain(`the rest: ${info.grouped.length} nodes, ${group.count} hits`);
            dispatch(root, "mouseout");

            // A click on it goes back to the view the group was in.
            dispatch(root, "click");
            await settle();
            for (const [kind, d, i] of events) {
                expect([kind, d, i.expandedGroup, i.kind]).toEqual([kind, firmicutes, group, "node"]);
                expect(i.grouped).toEqual(info.grouped);
            }
            expect(events.map(e => e[0])).toEqual(["in", "click"]);
            expect(roots[2][0]).toBe(firmicutes);
            expect(hasCell(element, "Clostridia")).toBe(true);
        });

        it("should zoom to a member of a unit, and out to its parent in the data, also with a right click on a gap",
            async() => {
                const settings = rankSettings();
                const roots: string[] = [];
                settings.rerootCallback = (d: DataNode) => roots.push(d.name);
                const { element, icicle } = await createIcicle(settings);

                const family = data(cellNamed(element, "Lachnospiraceae")).node as DataNode;
                icicle.reroot(family.id);
                await settle();
                const member = cellsOf(element).find(g => data(g).parent?.kind === "unit")!;
                const name = data(member).node.name;
                dispatch(member, "click");
                await settle();
                expect(roots[roots.length - 1]).toEqual(name);

                // The member is the root cell of the view; a right click outside every cell zooms out to the family.
                const svg = element.querySelector("svg")!;
                const event = new (svg.ownerDocument.defaultView!).MouseEvent("contextmenu", {
                    bubbles: true,
                    cancelable: true
                });
                svg.dispatchEvent(event);
                await settle();
                expect(event.defaultPrevented).toBe(true);
                expect(roots[roots.length - 1]).toEqual("Lachnospiraceae");
                expect(element.querySelector("rect.bridge")).toBeNull();
            });

        it("should expand a group inside a unit below the cell of the parent, and zoom out with Escape", async() => {
            const settings = rankSettings();
            settings.skippedLevels = "bridge";
            settings.groupMaxChildren = 2;
            const roots: string[] = [];
            settings.rerootCallback = (d: DataNode) => roots.push(d.name);
            const { element, icicle } = await createIcicle(settings);

            const family = data(cellNamed(element, "Lachnospiraceae")).node as DataNode;
            icicle.reroot(family.id);
            await settle();

            // The species without a genus form a unit, whose small members are grouped.
            const other = cellsOf(element).find(g => data(g).kind === "other" && data(g).parent?.kind === "unit")!;
            const count = data(other).node.count;
            dispatch(other, "click");
            await settle();

            const root = cellNamed(element, "Lachnospiraceae");
            expect(root.querySelector("rect.bridge")).not.toBeNull();
            expect(headersOf(element)).toEqual(["FAMILY", "GENUS", "SPECIES"]);
            expect(secondaryOf(root)).toEqual(`${count} of ${family.count}`);

            key(cellsOf(element)[1], "Escape");
            await settle();
            expect(roots[roots.length - 1]).toEqual("Lachnospiraceae");
            expect(cellsOf(element).filter(g => g.classList.contains("other")).map(labelOf)).toContain("other");
        });

        it("should give the parent in the data for a group inside an expanded group", async() => {
            const roots: [DataNode, IcicleCellInfo][] = [];
            const settings = new IcicleSettings();
            settings.groupMaxChildren = 2;
            settings.minCellSize = 0;
            settings.rerootCallback = (d: DataNode, info: IcicleCellInfo) => roots.push([d, info]);
            const { element } = await createIcicle(settings);

            // A group large enough to hold a group of its own once it is expanded.
            dispatch(cellsOf(element).find(g => data(g).kind === "other" && data(g).node.children.length >= 4)!,
                "click");
            await settle();
            const parent = roots[roots.length - 1][1].parent!;

            const inner = cellsOf(element).find(g => g.classList.contains("other"))!;
            const count = data(inner).node.count;
            dispatch(inner, "click");
            await settle();

            const info = roots[roots.length - 1][1];
            expect(info.kind).toEqual("other");
            expect(info.parent).toBe(parent);
            // The root cell is still the parent, now with the count of the inner group.
            expect(secondaryOf(cellNamed(element, parent.name))).toEqual(`${count} of ${parent.count}`);
        });

        it("should look through nodes without a level, and zoom out to the nearest ancestor with a cell", async() => {
            const roots: [string, IcicleCellInfo][] = [];
            const settings = rankSettings();
            settings.rerootCallback = (d: DataNode, info: IcicleCellInfo) => roots.push([d.name, info]);
            const { element, icicle } = await createIcicle(settings);

            // Euarchontoglires is a superorder: it has no cell, and the view shows its orders.
            icicle.reroot(314146);
            await settle();
            expect(hasCell(element, "Euarchontoglires")).toBe(false);
            expect(hasCell(element, "Primates")).toBe(true);

            // From Primates, zooming out passes Euarchontoglires and lands on Mammalia.
            dispatch(cellNamed(element, "Primates"), "click");
            await settle();
            expect(roots[roots.length - 1][1].parent!.name).toEqual("Euarchontoglires");
            dispatch(cellNamed(element, "Primates"), "click");
            await settle();
            expect(roots[roots.length - 1][0]).toEqual("Mammalia");
        });

        it("should take every right click, and zoom out where it can", async() => {
            const rightClick = (target: Element) => {
                const event = new (target.ownerDocument.defaultView!).MouseEvent("contextmenu", {
                    bubbles: true,
                    cancelable: true
                });
                target.dispatchEvent(event);
                return event.defaultPrevented;
            };

            const roots: string[] = [];
            const settings = new IcicleSettings();
            settings.rerootCallback = (d: DataNode) => roots.push(d.name);
            const { element, icicle } = await createIcicle(settings);

            // At the root of the data there is nothing to zoom out to: the click is taken, and the view stays.
            expect(rightClick(cellNamed(element, "Bacteria"))).toBe(true);
            await settle();
            expect(roots).toEqual(["root"]);
            expect(hasCell(element, "Eukaryota")).toBe(true);

            icicle.reroot(2);
            await settle();
            expect(hasCell(element, "Eukaryota")).toBe(false);
            expect(rightClick(cellNamed(element, "Bacteria"))).toBe(true);
            await settle();
            expect(hasCell(element, "Eukaryota")).toBe(true);
            expect(roots[roots.length - 1]).toEqual("root");
        });

        it("should not expand a group when that is turned off", async() => {
            const roots: string[] = [];
            const settings = new IcicleSettings();
            settings.groupMaxChildren = 2;
            settings.enableExpandOther = false;
            settings.rerootCallback = (d: DataNode) => roots.push(d.name);
            const { element } = await createIcicle(settings);

            dispatch(cellsOf(element).find(g => g.classList.contains("other"))!, "click");
            await settle();
            expect(roots).toEqual(["root"]);
        });

        it("should zoom with the keyboard and move the focus along", async() => {
            const roots: string[] = [];
            const settings = new IcicleSettings();
            settings.rerootCallback = (d: DataNode) => roots.push(d.name);
            const { element } = await createIcicle(settings);
            const focused = () => element.ownerDocument.activeElement as Element;

            const bacteria = cellNamed(element, "Bacteria");
            expect(bacteria.getAttribute("tabindex")).toEqual("0");
            expect(bacteria.getAttribute("role")).toEqual("button");

            key(bacteria, "Enter");
            await settle();
            expect(focused()).toBe(cellNamed(element, "Bacteria"));
            key(cellNamed(element, "Firmicutes"), " ");
            await settle();
            expect(focused()).toBe(cellNamed(element, "Firmicutes"));
            key(focused(), "Backspace");
            await settle();
            expect(focused()).toBe(cellNamed(element, "Firmicutes"));
            key(focused(), "Escape");
            await settle();
            expect(roots).toEqual(["root", "Bacteria", "Firmicutes", "Bacteria", "root"]);
            expect(focused()).toBe(cellNamed(element, "Bacteria"));
        });

        it("should keep the focus when a group is expanded and collapsed with the keyboard", async() => {
            const settings = new IcicleSettings();
            settings.groupMaxChildren = 2;
            const { element } = await createIcicle(settings);
            const focused = () => element.ownerDocument.activeElement as Element;

            const other = cellsOf(element).find(g => g.classList.contains("other") && data(g).parent?.kind === "node")!;
            const parent = data(other).parent.node.name;
            other.focus();
            key(other, "Enter");
            await settle();
            expect(focused()).toBe(cellNamed(element, parent));

            key(focused(), "Escape");
            await settle();
            expect(focused().classList.contains("other")).toBe(true);
        });

        it("should offer no tab stops and leave the context menu alone when clicks do not zoom", async() => {
            const settings = new IcicleSettings();
            settings.enableRerootOnClick = false;
            const roots: string[] = [];
            settings.rerootCallback = (d: DataNode) => roots.push(d.name);
            const { element, icicle } = await createIcicle(settings);
            icicle.reroot(2);
            await settle();

            expect(element.querySelector("[tabindex]")).toBeNull();
            expect(element.querySelector("[role=button]")).toBeNull();
            const event = new (element.ownerDocument.defaultView!).MouseEvent("contextmenu", {
                bubbles: true,
                cancelable: true
            });
            cellNamed(element, "Bacteria").dispatchEvent(event);
            key(cellNamed(element, "Bacteria"), "Escape");
            await settle();
            expect(event.defaultPrevented).toBe(false);
            expect(roots).toEqual(["root", "Bacteria"]);
        });
    });

    describe("groups and units of nodes the layout made", () => {
        // P holds a, b and w at level 2 and y1..y5 at level 3: the unit of the y's is grouped with w.
        const tree = node("root", [
            node("P", [leaf("a", 60), leaf("b", 25), leaf("w", 7),
                ...[3, 2, 1, 1, 1].map((count, i) => leaf(`y${i + 1}`, count))]),
            leaf("S", 40)
        ]);
        const levels = { root: 0, P: 1, S: 1, a: 2, b: 2, w: 2, y1: 3, y2: 3, y3: 3, y4: 3, y5: 3 };

        it("should list the nodes of the data in a group whose first member is a unit", async() => {
            const infos: IcicleCellInfo[] = [];
            const settings = new IcicleSettings();
            settings.getLevel = byName(levels);
            settings.groupMaxChildren = 2;
            settings.minCellSize = 0;
            settings.mouseIn = (_d: DataNode, _p, info: IcicleCellInfo) => infos.push(info);
            const { element } = await createIcicle(settings, tree);

            dispatch(cellsOf(element).find(g => g.classList.contains("other"))!, "mouseover");
            expect(infos[0].grouped.map(n => n.name)).toEqual(["y1", "y2", "y3", "y4", "y5", "w"]);
            expect(infos[0]).toMatchObject({ branch: 0, depth: 2 });
            expect(settings.getTooltipText(data(cellsOf(element).find(g => g.classList.contains("other"))!).node,
                infos[0])).toEqual("6 nodes, 15 hits");
        });

        it("should write counts, node counts and levels with the formats in the settings", async() => {
            const infos: IcicleCellInfo[] = [];
            const settings = new IcicleSettings();
            settings.getLevel = byName(levels);
            settings.groupMaxChildren = 2;
            settings.minCellSize = 0;
            settings.formatCount = (count: number) => `${count} proteins`;
            settings.formatNodeCount = (count: number) => `${count} taxa`;
            settings.levelsName = "ranks";
            settings.mouseIn = (_d: DataNode, _p, info: IcicleCellInfo) => infos.push(info);
            const { element } = await createIcicle(settings, tree);

            const other = cellsOf(element).find(g => g.classList.contains("other"))!;
            dispatch(other, "mouseover");
            expect(settings.getTooltipText(data(other).node, infos[0])).toEqual("6 taxa, 15 proteins");
            expect(element.ownerDocument.querySelector(".tip")!.textContent).toContain("6 taxa, 15 proteins");
            dispatch(other, "mouseout");

            // The root cell of the expanded group; its second line stays the bare counts.
            dispatch(other, "click");
            await settle();
            const root = cellNamed(element, "P");
            dispatch(root, "mouseover");
            expect(settings.getTooltipText(data(root).node, infos[infos.length - 1]))
                .toEqual("other: 6 taxa, 15 proteins");
            expect(secondaryOf(root)).toEqual("15 of 100");
            expect(root.getAttribute("aria-label")).toEqual("P, 15 of 100, other: 6 taxa");
            dispatch(root, "mouseout");

            // A cell with levels below that are not shown.
            settings.levels = 2;
            const shallow = await createIcicle(settings, tree);
            const p = cellNamed(shallow.element, "P");
            dispatch(p, "mouseover");
            expect(settings.getTooltipText(data(p).node, infos[infos.length - 1]))
                .toEqual("100 proteins, more ranks below");
            expect(secondaryOf(p)).toEqual("100");
            expect(p.getAttribute("aria-label")).toEqual("P, 100, more ranks below");
        });

        it("should zoom out of a group inside a unit inside an expanded group to that group", async() => {
            const roots: [string, IcicleCellInfo][] = [];
            const settings = new IcicleSettings();
            settings.getLevel = byName(levels);
            settings.groupMaxChildren = 2;
            settings.minCellSize = 0;
            settings.rerootCallback = (d: DataNode, info: IcicleCellInfo) => roots.push([d.name, info]);
            const { element } = await createIcicle(settings, tree);

            dispatch(cellsOf(element).find(g => g.classList.contains("other"))!, "click");
            await settle();
            dispatch(cellsOf(element).find(g => g.classList.contains("other"))!, "click");
            await settle();
            expect(roots[2][1].grouped.map(n => n.name)).toEqual(["y3", "y4", "y5"]);

            key(cellsOf(element)[0], "Escape");
            await settle();
            expect(roots[3][1].grouped.map(n => n.name)).toEqual(["y1", "y2", "y3", "y4", "y5", "w"]);
        });

        it("should expand a group under a root without a level without a root cell, and zoom out to it", async() => {
            const roots: string[] = [];
            const settings = new IcicleSettings();
            const children = [50, 30, 10, 6, 4].map((count, i) => leaf(`o${i + 1}`, count));
            settings.getLevel = byName({ root: 0, M: 1, z: 2, o1: 2, o2: 2, o3: 2, o4: 2, o5: 2 });
            settings.levelNames = ["L0", "L1", "L2"];
            settings.groupMaxChildren = 2;
            settings.rerootCallback = (d: DataNode) => roots.push(d.name);
            const { element, icicle } = await createIcicle(settings,
                node("root", [node("M", [node("E", children, 500), leaf("z", 20)])]));

            icicle.reroot(500);
            await settle();
            dispatch(cellsOf(element).find(g => g.classList.contains("other"))!, "click");
            await settle();
            expect(headersOf(element)).toEqual(["L2"]);
            expect(cellsOf(element).map(labelOf)).toEqual(["o3", "o4", "o5"]);

            key(cellsOf(element)[0], "Escape");
            await settle();
            expect(roots).toEqual(["root", "E", "other", "E"]);
        });
    });

    describe("at a narrow width", () => {
        it("should show only the levels that fit, mark the cells with hidden levels, and move with a zoom", async() => {
            const shown: { visible: number[], all: number[] }[] = [];
            const settings = rankSettings();
            settings.minLevelSize = 120;
            settings.visibleLevelsCallback = (visible: number[], all: number[]) => shown.push({ visible, all });
            const { element, icicle } = await createIcicle(settings);
            icicle.resize(390, 500);
            await settle();

            // 390 pixels hold three columns of 120.
            const last = shown[shown.length - 1];
            expect(last.visible).toHaveLength(3);
            expect(last.all.length).toBeGreaterThan(3);
            const widths = Array.from(element.querySelectorAll("g.header rect")).map(r => num(r, "width"));
            expect(widths).toHaveLength(3);
            widths.forEach(w => expect(w + settings.cellGap).toBeGreaterThanOrEqual(120 - 1e-6));

            const marked = cellsOf(element).filter(g => g.querySelector("path.level-mark"));
            expect(marked.length).toBeGreaterThan(0);
            marked.forEach(g => expect(g.getAttribute("aria-label")).toContain("more levels below"));

            dispatch(marked[0], "click");
            await settle();
            expect(shown[shown.length - 1].visible[0]).toBeGreaterThan(last.visible[0]);
        });

        it("should mark a cell whose unit is cut off, and show the members of the unit after a zoom", async() => {
            const tree = node("root", [
                node("P", [leaf("x", 6), leaf("y", 4)]),
                node("Q", [node("q", [leaf("qq", 5)])])
            ]);
            const settings = new IcicleSettings();
            settings.getLevel = byName({ root: 0, P: 1, x: 2, y: 3, Q: 1, q: 2, qq: 3 });
            settings.hideEmptyLevels = false;
            const shown: number[][] = [];
            settings.visibleLevelsCallback = (visible: number[]) => shown.push(visible);

            // Three of the four levels fit.
            settings.minLevelSize = 250;
            const three = await createIcicle(settings, tree);
            expect(shown[shown.length - 1]).toEqual([0, 1, 2]);
            const p = cellNamed(three.element, "P");
            expect(p.querySelector("path.level-mark")).not.toBeNull();
            expect(p.getAttribute("aria-label")).toContain("more levels below");

            // Two fit: the view of P still reaches y, the member of its unit.
            settings.minLevelSize = 400;
            const two = await createIcicle(settings, tree);
            dispatch(cellNamed(two.element, "P"), "click");
            await settle();
            expect(shown[shown.length - 1]).toEqual([1, 2, 3]);
            expect(hasCell(two.element, "y")).toBe(true);
        });

        it("should give columns sized after their labels at least the minimum", async() => {
            const settings = rankSettings();
            settings.minLevelSize = 90;
            settings.enableLabelWidths = true;
            const { element } = await createIcicle(settings);

            const widths = Array.from(element.querySelectorAll("g.header rect")).map(r => num(r, "width"));
            expect(widths.length).toBeGreaterThan(2);
            widths.forEach(w => expect(w + settings.cellGap).toBeGreaterThanOrEqual(90 - 1e-6));
            expect(new Set(widths.map(Math.round)).size).toBeGreaterThan(1);
        });
    });

    describe("following the size of its element", () => {
        /**
         * Replaces ResizeObserver with one the test reports sizes through.
         */
        function fakeResizeObservers() {
            const observers: { callback: ResizeObserverCallback, disconnected: boolean }[] = [];
            const original = (globalThis as any).ResizeObserver;
            (globalThis as any).ResizeObserver = class {
                private readonly entry: { callback: ResizeObserverCallback, disconnected: boolean };
                constructor(callback: ResizeObserverCallback) {
                    this.entry = { callback, disconnected: false };
                    observers.push(this.entry);
                }
                observe() {
                    // The test reports sizes through the callback.
                }
                disconnect() {
                    this.entry.disconnected = true;
                }
            };
            const report = (index: number, width: number) => observers[index].callback(
                [{ contentRect: { width, height: 300 } } as unknown as ResizeObserverEntry],
                {} as ResizeObserver
            );
            return { observers, report, restore: () => (globalThis as any).ResizeObserver = original };
        }

        it("should keep its size without ResizeObserver, and leave nothing behind after destroy", async() => {
            const settings = new IcicleSettings();
            settings.autoResize = "width";
            const { element, icicle } = await createIcicle(settings);

            expect(element.querySelector("svg")!.getAttribute("width")).toEqual("800");
            icicle.destroy();
            expect(element.children.length).toEqual(0);
        });

        it("should lay out a new width once per frame and keep the root, also after a detach", async() => {
            const fake = fakeResizeObservers();
            try {
                const settings = new IcicleSettings();
                settings.autoResize = "width";
                const { element, icicle } = await createIcicle(settings);
                icicle.reroot(2759, false);
                await settle();

                fake.report(0, 500);
                fake.report(0, 450);
                await settle();
                const svg = element.querySelector("svg")!;
                expect(svg.getAttribute("width")).toEqual("450");
                expect(svg.getAttribute("height")).toEqual("500");
                expect(hasCell(element, "Bacteria")).toBe(false);

                // A detached element reports no size and keeps being followed.
                const parent = element.parentElement!;
                element.remove();
                fake.report(0, 0);
                parent.appendChild(element);
                fake.report(0, 600);
                await settle();
                expect(fake.observers[0].disconnected).toBe(false);
                expect(svg.getAttribute("width")).toEqual("600");
            } finally {
                fake.restore();
            }
        });

        it("should stop following an element that was cleared or taken over", async() => {
            const fake = fakeResizeObservers();
            try {
                const settings = new IcicleSettings();
                settings.autoResize = "width";

                // Another visualization (or a new icicle) clears the element.
                const first = await createIcicle(settings);
                HostUtilities.clear(first.element);
                expect(fake.observers[0].disconnected).toBe(true);

                // An application empties the element itself.
                const second = await createIcicle(settings);
                second.element.innerHTML = "";
                fake.report(1, 300);
                await settle();
                expect(fake.observers[1].disconnected).toBe(true);
                expect(second.element.children.length).toEqual(0);
            } finally {
                fake.restore();
            }
        });
    });

    afterAll(async() => {
        await browser.close();
    });
});
