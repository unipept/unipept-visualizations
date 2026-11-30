import { waitForCondition, waitForPromises } from "../../../test/TestUtils";
import TestConsts from "./../../../test/TestConsts";
import { createTestDom } from "../../../test/TestDom";
import IcicleSettings, { IcicleCellInfo } from "./../IcicleSettings";
import { JSDOM } from "jsdom";
import Icicle from "./../Icicle";
import DataNode from "./../../../DataNode";
import HostUtilities from "./../../../utilities/HostUtilities";
import Treemap from "./../../treemap/Treemap";
import { describe, it, expect, beforeAll, afterAll } from "vitest";

import puppeteer from "puppeteer";
import taxonomyObject from "../../../test/resources/taxonomy.json";

const ranks = ["SUPERKINGDOM", "KINGDOM", "PHYLUM", "CLASS", "ORDER", "FAMILY", "GENUS", "SPECIES"];

describe("Icicle", () => {
    let browser: any;

    async function createIcicle(jsDom: JSDOM, settings: IcicleSettings): Promise<Icicle> {
        const element = jsDom.window.document.getElementById("visualization")!;

        settings.width = 800;
        settings.height = 500;
        settings.animationDuration = 0;

        const icicle = new Icicle(element, taxonomyObject, settings);

        await waitForCondition(() => !!element.querySelector("g.cell rect[width]"), 2000, 100);
        await waitForPromises(100);

        return icicle;
    }

    function cellsOf(element: HTMLElement): SVGGElement[] {
        return Array.from(element.querySelectorAll<SVGGElement>("g.cell"));
    }

    const data = (g: Element): any => (g as any).__data__;

    function cellNamed(element: HTMLElement, name: string): SVGGElement {
        const cell = cellsOf(element).find(g => data(g).kind !== "bridge" && data(g).node.name === name);
        expect(cell).toBeDefined();
        return cell!;
    }

    function dispatch(jsDom: JSDOM, target: Element, type: string) {
        // new Event("click") does apparently not work in combination with JSDOM
        const event = jsDom.window.document.createEvent("CustomEvent");
        event.initEvent(type, true, true);
        target.dispatchEvent(event);
    }

    async function makeScreenshot(jsDom: JSDOM): Promise<any> {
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
            const jsDom = createTestDom();
            await createIcicle(jsDom, new IcicleSettings());
            expect(await makeScreenshot(jsDom)).toMatchImageSnapshot(TestConsts.resolveImageSnapshotFolder(__filename));
        });

        it("should render ranks as levels with headers", async() => {
            const jsDom = createTestDom();
            await createIcicle(jsDom, rankSettings());
            expect(await makeScreenshot(jsDom)).toMatchImageSnapshot(TestConsts.resolveImageSnapshotFolder(__filename));
        });

        it("should render the levels from top to bottom in the vertical orientation", async() => {
            const jsDom = createTestDom();
            const settings = rankSettings();
            settings.orientation = "vertical";
            await createIcicle(jsDom, settings);
            expect(await makeScreenshot(jsDom)).toMatchImageSnapshot(TestConsts.resolveImageSnapshotFolder(__filename));
        });

        it("should render named children at a minimum size", async() => {
            const jsDom = createTestDom();
            const settings = rankSettings();
            settings.minNodeSize = 18;
            settings.groupMaxChildren = 4;
            await createIcicle(jsDom, settings);
            expect(await makeScreenshot(jsDom)).toMatchImageSnapshot(TestConsts.resolveImageSnapshotFolder(__filename));
        });

        it("should let a cell cover the level its children skip, and bridge the band of a later child", async() => {
            const jsDom = createTestDom();
            const element = jsDom.window.document.getElementById("visualization")!;
            await createIcicle(jsDom, rankSettings());

            // Bacteria has no kingdom below it, so its cell covers the kingdom column, which Metazoa starts in.
            const rect = (name: string) => cellNamed(element, name).querySelector("rect")!;
            const right = (r: Element) => Number(r.getAttribute("x")) + Number(r.getAttribute("width"));
            expect(right(rect("Bacteria"))).toBeGreaterThan(right(rect("Metazoa")) - 2);
            expect(right(rect("Eukaryota"))).toBeLessThan(Number(rect("Metazoa").getAttribute("x")));

            // The root has no rank in the list, so it gets no cell.
            expect(cellsOf(element).some(g => data(g).kind === "node" && data(g).node.name === "root")).toBe(false);
            expect(element.querySelector("g.cell rect.bridge")).not.toBeNull();
            expect(Array.from(element.querySelectorAll("g.header text")).map(h => h.textContent)).toContain("PHYLUM");
        });

        it("should size a column after labels that are drawn only", async() => {
            const jsDom = createTestDom();
            const element = jsDom.window.document.getElementById("visualization")!;
            const settings = new IcicleSettings();
            settings.width = 800;
            settings.height = 500;
            settings.animationDuration = 0;
            settings.cellGap = 2;
            settings.enableLabelWidths = true;

            // 286 of 10000 is 14.3 pixels before the gap and 12.3 pixels drawn: too small for its label.
            const long = "Thermoanaerobacterales Family III. Incertae Sedis, with an even longer name";
            const tree = {
                name: "root", count: 10000, selfCount: 0, children: [
                    { name: "Big", count: 9714, selfCount: 9714 },
                    { name: long, count: 286, selfCount: 286 }
                ]
            };
            new Icicle(element, tree, settings);
            await waitForCondition(() => !!element.querySelector("g.cell rect[width]"), 2000, 100);
            await waitForPromises(100);

            expect(cellNamed(element, long).querySelector("text.label")!.textContent).toEqual("");
            // Both columns hold only short labels, so they get the same width.
            const width = (name: string) =>
                Number(cellNamed(element, name).querySelector("rect")!.getAttribute("width"));
            expect(width("Big")).toBeCloseTo(width("root"), 0);
        });

        for (const orientation of ["horizontal", "vertical"] as const) {
            it(`should draw a unit as one rounded bridge inside the group of its parent, ${orientation}`, async() => {
                const jsDom = createTestDom();
                const element = jsDom.window.document.getElementById("visualization")!;
                const settings = rankSettings();
                settings.orientation = orientation;
                settings.cellGap = 3;
                settings.cornerRadius = 4;
                await createIcicle(jsDom, settings);

                const attr = (r: Element, name: string) => Number(r.getAttribute(name));
                const bridges = Array.from(element.querySelectorAll("g.cell > g.shape > rect.bridge"));
                expect(bridges.length).toBeGreaterThan(0);
                expect(cellsOf(element).some(g => data(g).kind === "bridge")).toBe(false);

                let checked = 0;
                for (const bridge of bridges) {
                    const group = bridge.closest("g.cell")!;
                    // The group is that of the nearest cell that is not a bridge itself.
                    let owner = data(bridge);
                    while (owner.kind === "bridge") {
                        owner = owner.parent;
                    }
                    expect(owner).toBe(data(group));
                    if (data(bridge).parent !== data(group)) {
                        continue;
                    }
                    // A bridge of the cell itself: it starts inside the cell, by the corner radius of the cell plus
                    // the largest radius the bridge can get plus one pixel.
                    const main = group.querySelector("rect.main")!;
                    const horizontal = orientation === "horizontal";
                    const along = horizontal ? ["x", "width"] : ["y", "height"];
                    const across = horizontal ? "height" : "width";
                    const parentEnd = attr(main, along[0]) + attr(main, along[1]);
                    const overlap = parentEnd - attr(bridge, along[0]);
                    const expected = Math.min(
                        attr(main, "rx") + Math.min(4, attr(bridge, across) / 4) + 1,
                        attr(main, along[1])
                    );
                    expect(overlap).toBeCloseTo(expected, 6);
                    const side = Math.min(attr(bridge, "width"), attr(bridge, "height"));
                    expect(attr(bridge, "rx")).toBeCloseTo(side < 4 ? 0 : Math.min(4, side / 4), 6);
                    checked++;
                }
                expect(checked).toBeGreaterThan(0);
            });
        }

        it("should treat the bridge and its parent as one shape for hover, tooltip and click", async() => {
            const jsDom = createTestDom();
            const element = jsDom.window.document.getElementById("visualization")!;
            const events: string[] = [];
            const settings = rankSettings();
            settings.tooltipContainer = element;
            settings.mouseIn = (d: DataNode) => events.push(`in ${d.name}`);
            settings.clickCallback = (d: DataNode) => events.push(`click ${d.name}`);
            await createIcicle(jsDom, settings);

            const bridge = element.querySelector("g.cell rect.bridge")!;
            const group = bridge.closest("g.cell")!;
            const parent = data(group).node.name;
            bridge.dispatchEvent(new jsDom.window.MouseEvent("mouseover", {
                view: jsDom.window as unknown as Window,
                bubbles: true,
                clientX: 100,
                clientY: 50
            }));
            expect(group.classList.contains("on-path")).toBe(true);
            expect(element.querySelector(".tip")!.textContent).toContain(parent);

            dispatch(jsDom, bridge, "click");
            expect(events).toEqual([`in ${parent}`, `click ${parent}`]);
            expect(bridge.getAttribute("tabindex")).toBeNull();
        });

        it("should keep thin cells visible and square with a wide gap and a large radius", async() => {
            const jsDom = createTestDom();
            const element = jsDom.window.document.getElementById("visualization")!;
            const settings = new IcicleSettings();
            settings.cellGap = 3;
            settings.cornerRadius = 12;
            await createIcicle(jsDom, settings);

            const rects = Array.from(element.querySelectorAll("g.cell rect"));
            const sides = rects.map(r => Math.min(Number(r.getAttribute("width")), Number(r.getAttribute("height"))));
            expect(sides.some(side => side < 3)).toBe(true);
            sides.forEach((side, i) => {
                expect(side).toBeGreaterThan(0);
                const radius = Number(rects[i].getAttribute("rx"));
                expect(radius).toBeLessThanOrEqual(side / 4 + 1e-9);
                if (side < 4) {
                    expect(radius).toEqual(0);
                }
            });
        });

        it("should keep the default for the sides of the padding that are not given", async() => {
            const jsDom = createTestDom();
            const element = jsDom.window.document.getElementById("visualization")!;
            const settings = new IcicleSettings();
            settings.padding = { top: 10 } as any;
            await createIcicle(jsDom, settings);

            const root = cellNamed(element, "root").querySelector("rect")!;
            expect(Number(root.getAttribute("y"))).toBeGreaterThanOrEqual(10);
            expect(Number(root.getAttribute("x"))).toBeLessThan(2);
            expect(Number.isNaN(Number(root.getAttribute("height")))).toBe(false);
        });

        it("should give named children the minimum size in the vertical orientation", async() => {
            const jsDom = createTestDom();
            const element = jsDom.window.document.getElementById("visualization")!;
            const settings = new IcicleSettings();
            settings.orientation = "vertical";
            settings.minNodeSize = 18;
            settings.groupMaxChildren = 3;
            settings.cellGap = 0;
            await createIcicle(jsDom, settings);

            // Along the count axis, which is the width in the vertical orientation.
            const enlarged = cellsOf(element).filter(g => data(g).kind === "node" && data(g).scale > 1 + 1e-9);
            expect(enlarged.length).toBeGreaterThan(0);
            enlarged.forEach(g => expect(Number(g.querySelector("rect")!.getAttribute("width"))).toBeCloseTo(18, 6));

            const compressed = cellsOf(element).filter(g => data(g).kind === "other" && data(g).scale < 1);
            expect(compressed.length).toBeGreaterThan(0);
            expect(compressed.some(g => g.querySelector("path.scale-mark") !== null)).toBe(true);
            // Marks are only drawn where they show.
            const marked = cellsOf(element).filter(g => data(g).kind === "node" && g.querySelector("path.scale-mark"));
            expect(marked).toHaveLength(0);
        });
    });

    describe("data", () => {
        it("should draw nodes with the same id in cells of their own, and keep an id of 0", async() => {
            const jsDom = createTestDom();
            const element = jsDom.window.document.getElementById("visualization")!;
            const clicked: number[] = [];
            const settings = new IcicleSettings();
            settings.clickCallback = (d: DataNode) => clicked.push(d.id);
            settings.enableRerootOnClick = false;
            settings.animationDuration = 0;

            new Icicle(element, {
                id: 0, name: "root", count: 10, selfCount: 0, children: [
                    { id: 7, name: "x", count: 6, selfCount: 6 },
                    { id: 7, name: "y", count: 4, selfCount: 4 }
                ]
            }, settings);
            await waitForCondition(() => !!element.querySelector("g.cell rect[width]"), 2000, 100);
            await waitForPromises(100);

            const y = (name: string) => Number(cellNamed(element, name).querySelector("rect")!.getAttribute("y"));
            expect(cellsOf(element)).toHaveLength(3);
            expect(y("x")).not.toEqual(y("y"));

            dispatch(jsDom, cellNamed(element, "root"), "click");
            expect(clicked).toEqual([0]);
        });

        it("should round levels, so that a fractional level gets a column", async() => {
            const jsDom = createTestDom();
            const element = jsDom.window.document.getElementById("visualization")!;
            const settings = new IcicleSettings();
            settings.getLevel = d => d.depth * 1.1;
            settings.hideEmptyLevels = false;
            await createIcicle(jsDom, settings);

            const values = Array.from(element.querySelectorAll("g.cell rect"))
                .flatMap(r => ["x", "y", "width", "height"].map(a => Number(r.getAttribute(a))));
            expect(values.every(Number.isFinite)).toBe(true);
        });
    });

    describe("teardown", () => {
        it("should leave an element that another visualization took over alone", async() => {
            const jsDom = createTestDom();
            const element = jsDom.window.document.getElementById("visualization")!;
            const icicle = await createIcicle(jsDom, new IcicleSettings());

            new Treemap(element, taxonomyObject, { width: 400, height: 300 } as any);
            const before = element.innerHTML;
            icicle.destroy();
            expect(element.innerHTML).toEqual(before);
            expect(element.classList.contains("treemap")).toBe(true);
        });

        it("should remove what it drew and its class, and do nothing when destroyed again", async() => {
            const jsDom = createTestDom();
            const element = jsDom.window.document.getElementById("visualization")!;
            const icicle = await createIcicle(jsDom, new IcicleSettings());

            icicle.destroy();
            expect(element.querySelector("svg")).toBeNull();
            expect(element.classList.contains("icicle")).toBe(false);
            expect(() => icicle.destroy()).not.toThrow();
        });
    });

    describe("interaction", () => {
        it("should zoom into a clicked cell and back out, passing the node and its info", async() => {
            const jsDom = createTestDom();
            const element = jsDom.window.document.getElementById("visualization")!;

            const roots: [string, IcicleCellInfo][] = [];
            const clicks: string[] = [];
            const settings = new IcicleSettings();
            settings.rerootCallback = (d: DataNode, info: IcicleCellInfo) => roots.push([d.name, info]);
            settings.clickCallback = (d: DataNode) => clicks.push(d.name);
            const icicle = await createIcicle(jsDom, settings);
            expect(roots.map(r => r[0])).toEqual(["root"]);

            dispatch(jsDom, cellNamed(element, "Bacteria"), "click");
            await waitForPromises(200);
            expect(clicks).toEqual(["Bacteria"]);
            expect(roots[1][0]).toEqual("Bacteria");
            expect(roots[1][1]).toMatchObject({ kind: "node", grouped: [], depth: 1, branch: 0 });
            expect(roots[1][1].parent!.name).toEqual("root");
            expect(cellsOf(element).some(g => data(g).node.name === "Eukaryota")).toBe(false);

            dispatch(jsDom, cellNamed(element, "Bacteria"), "click");
            await waitForPromises(200);
            expect(roots.map(r => r[0])).toEqual(["root", "Bacteria", "root"]);

            // Eukaryota by id, and back with reset.
            icicle.reroot(2759);
            await waitForPromises(200);
            expect(cellsOf(element).some(g => data(g).node.name === "Bacteria")).toBe(false);
            icicle.reset();
            await waitForPromises(200);
            expect(cellsOf(element).some(g => data(g).node.name === "Bacteria")).toBe(true);
        });

        it("should mark the path to the hovered cell and pass the info to the mouse callbacks", async() => {
            const jsDom = createTestDom();
            const element = jsDom.window.document.getElementById("visualization")!;

            const events: string[] = [];
            const settings = new IcicleSettings();
            settings.mouseIn = (d: DataNode, _p, info: IcicleCellInfo) => events.push(`in ${d.name} ${info.depth}`);
            settings.mouseOut = (d: DataNode, info: IcicleCellInfo) => events.push(`out ${d.name} ${info.kind}`);
            await createIcicle(jsDom, settings);

            dispatch(jsDom, cellNamed(element, "Metazoa"), "mouseover");
            const onPath = cellsOf(element).filter(g => g.classList.contains("on-path")).map(g => data(g).node.name);
            expect(onPath.sort()).toEqual(["Eukaryota", "Metazoa", "root"]);

            dispatch(jsDom, cellNamed(element, "Metazoa"), "mouseout");
            expect(cellsOf(element).filter(g => g.classList.contains("on-path"))).toHaveLength(0);
            expect(events).toEqual(["in Metazoa 2", "out Metazoa node"]);
        });

        it("should expand a group below the cell of its parent, describe it in the info, and go back up", async() => {
            const jsDom = createTestDom();
            const element = jsDom.window.document.getElementById("visualization")!;

            const roots: [DataNode, IcicleCellInfo][] = [];
            const events: [string, DataNode, IcicleCellInfo][] = [];
            const settings = new IcicleSettings();
            settings.groupMaxChildren = 2;
            settings.otherLabel = "the rest";
            settings.tooltipContainer = element;
            settings.rerootCallback = (d: DataNode, info: IcicleCellInfo) => roots.push([d, info]);
            settings.mouseIn = (d: DataNode, _p, info: IcicleCellInfo) => events.push(["in", d, info]);
            settings.clickCallback = (d: DataNode, info: IcicleCellInfo) => events.push(["click", d, info]);
            await createIcicle(jsDom, settings);

            const other = cellsOf(element)
                .find(g => data(g).kind === "other" && data(g).node.children[0].name === "Negativicutes")!;
            expect(other).toBeDefined();
            const firmicutes = data(cellNamed(element, "Firmicutes")).node as DataNode;
            const before = cellNamed(element, "Firmicutes");

            dispatch(jsDom, other, "click");
            await waitForPromises(200);

            // The new root is reported as the group, as before.
            const [node, info] = roots[1];
            expect(node).toMatchObject({ name: "the rest", id: -1, extra: {} });
            expect(info.kind).toEqual("other");
            expect(info.grouped.map(n => n.name)).toContain("Negativicutes");
            expect(info.parent!.name).toEqual("Firmicutes");
            expect(info.expandedGroup).toBeNull();
            expect(settings.getTooltipText(node, info)).toEqual(`${info.grouped.length} nodes, ${node.count} hits`);

            // The root cell stands for Firmicutes, in the same element, with only the grouped nodes below it.
            const root = cellNamed(element, "Firmicutes");
            expect(root).toBe(before);
            expect(data(root)).toMatchObject({ part: node, from: 0, to: 1, startLevel: 2 });
            const below = cellsOf(element).filter(g => data(g).parent === data(root)).map(g => data(g).node);
            expect(below.length).toBeGreaterThan(0);
            below.filter(n => n.id !== -1).forEach(n => expect(info.grouped).toContain(n));
            expect(cellsOf(element).some(g => data(g).node.name === "Clostridia")).toBe(false);

            const part = `${node.count.toLocaleString("en-US")} of ${firmicutes.count.toLocaleString("en-US")}`;
            expect(root.querySelector("text.label")!.textContent).toEqual("Firmicutes");
            expect(root.querySelector("text.secondary-label")!.textContent).toEqual(part);
            expect(root.getAttribute("aria-label"))
                .toEqual(`Firmicutes, ${part}, the rest: ${info.grouped.length} nodes`);

            // Hovering it shows the parent, says it is an expanded group, and gives the parent with the group.
            events.length = 0;
            dispatch(jsDom, root, "mouseover");
            const tip = element.querySelector(".tip")!.textContent!;
            expect(tip).toContain("Firmicutes");
            expect(tip).toContain(`the rest: ${info.grouped.length} nodes, ${node.count} hits`);
            dispatch(jsDom, root, "mouseout");

            // A click on it goes back to the view the group was in.
            dispatch(jsDom, root, "click");
            await waitForPromises(200);
            for (const [kind, d, i] of events) {
                expect([kind, d, i.expandedGroup, i.kind]).toEqual([kind, firmicutes, node, "node"]);
            }
            expect(events.map(e => e[0])).toEqual(["in", "click"]);
            expect(roots[2][0]).toBe(firmicutes);
            expect(cellsOf(element).some(g => data(g).node.name === "Clostridia")).toBe(true);
            expect(cellsOf(element).some(g => data(g).part)).toBe(false);
        });

        it("should expand a group inside a unit below the cell of the parent, and zoom out with Escape", async() => {
            const jsDom = createTestDom();
            const element = jsDom.window.document.getElementById("visualization")!;
            const settings = rankSettings();
            settings.groupMaxChildren = 2;
            const roots: string[] = [];
            settings.rerootCallback = (d: DataNode) => roots.push(d.name);
            const icicle = await createIcicle(jsDom, settings);

            const family = data(cellNamed(element, "Lachnospiraceae")).node as DataNode;
            icicle.reroot(family.id);
            await waitForPromises(200);

            // The species without a genus form a unit, whose small members are grouped.
            const bridge = cellsOf(element).find(g => g.querySelector("rect.bridge"))!;
            expect(bridge).toBe(cellNamed(element, "Lachnospiraceae"));
            const other = cellsOf(element)
                .find(g => data(g).kind === "other" && data(g).parent?.kind === "bridge")!;
            dispatch(jsDom, other, "click");
            await waitForPromises(200);

            const root = cellNamed(element, "Lachnospiraceae");
            const group = data(root).part as DataNode;
            expect(group).toBe(data(other).node);
            expect(data(root).startLevel).toEqual(ranks.indexOf("FAMILY"));
            expect(root.querySelector("rect.bridge")).not.toBeNull();
            const headers = Array.from(element.querySelectorAll("g.header text")).map(t => t.textContent);
            expect(headers.slice(0, 3)).toEqual(["FAMILY", "GENUS", "SPECIES"]);
            expect(root.querySelector("text.secondary-label")!.textContent)
                .toEqual(`${group.count} of ${family.count}`);
            const members = cellsOf(element).filter(g => data(g).node !== family);
            expect(members.length).toBeGreaterThan(0);
            members.forEach(g => expect(data(g).startLevel).toEqual(ranks.indexOf("SPECIES")));

            members[0].dispatchEvent(new jsDom.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
            await waitForPromises(200);
            expect(roots[roots.length - 1]).toEqual("Lachnospiraceae");
            expect(cellsOf(element).some(g => g === other || data(g).key === data(other).key)).toBe(true);
        });

        it("should look through nodes without a level, and zoom out to the nearest ancestor with a cell", async() => {
            const jsDom = createTestDom();
            const element = jsDom.window.document.getElementById("visualization")!;

            const roots: [string, IcicleCellInfo][] = [];
            const settings = rankSettings();
            settings.rerootCallback = (d: DataNode, info: IcicleCellInfo) => roots.push([d.name, info]);
            const icicle = await createIcicle(jsDom, settings);

            // Under Mammalia, the orders of both superorders are sorted as one list.
            const orders = cellsOf(element)
                .filter(g => data(g).kind === "node" && data(g).parent?.node.name === "Mammalia")
                .sort((a, b) => data(a).from - data(b).from)
                .map(g => data(g).node.count);
            expect(orders).toEqual(orders.slice().sort((a, b) => b - a));

            // Euarchontoglires is a superorder: it has no cell, and the view shows its orders.
            icicle.reroot(314146);
            await waitForPromises(200);
            expect(cellsOf(element).some(g => data(g).node.name === "Euarchontoglires")).toBe(false);
            expect(cellsOf(element).some(g => data(g).node.name === "Primates")).toBe(true);

            // From Primates, zooming out passes Euarchontoglires and lands on Mammalia.
            dispatch(jsDom, cellNamed(element, "Primates"), "click");
            await waitForPromises(200);
            expect(roots[roots.length - 1][1].parent!.name).toEqual("Euarchontoglires");
            dispatch(jsDom, cellNamed(element, "Primates"), "click");
            await waitForPromises(200);
            expect(roots[roots.length - 1][0]).toEqual("Mammalia");
        });

        it("should only take the right click when it zooms out", async() => {
            const jsDom = createTestDom();
            const element = jsDom.window.document.getElementById("visualization")!;
            const rightClick = (target: Element) => {
                const event = new jsDom.window.MouseEvent("contextmenu", { bubbles: true, cancelable: true });
                target.dispatchEvent(event);
                return event.defaultPrevented;
            };

            const icicle = await createIcicle(jsDom, new IcicleSettings());
            // At the root of the data there is nothing to zoom out to.
            expect(rightClick(cellNamed(element, "Bacteria"))).toBe(false);
            icicle.reroot(2);
            await waitForPromises(200);
            expect(rightClick(cellNamed(element, "Bacteria"))).toBe(true);
            await waitForPromises(200);
            expect(cellsOf(element).some(g => data(g).node.name === "Eukaryota")).toBe(true);

            const fixed = createTestDom();
            const settings = new IcicleSettings();
            settings.enableRerootOnClick = false;
            await createIcicle(fixed, settings);
            const host = fixed.window.document.getElementById("visualization")!;
            expect(rightClick(cellNamed(host, "Bacteria"))).toBe(false);
        });

        it("should give the parent in the data for a group inside an expanded group", async() => {
            const jsDom = createTestDom();
            const element = jsDom.window.document.getElementById("visualization")!;

            const roots: [DataNode, IcicleCellInfo][] = [];
            const settings = new IcicleSettings();
            settings.groupMaxChildren = 2;
            settings.minCellSize = 0;
            settings.rerootCallback = (d: DataNode, info: IcicleCellInfo) => roots.push([d, info]);
            await createIcicle(jsDom, settings);

            // A group large enough to hold a group of its own once it is expanded.
            const outer = cellsOf(element).find(g => data(g).kind === "other" && data(g).node.children.length >= 4)!;
            dispatch(jsDom, outer, "click");
            await waitForPromises(200);
            const parent = roots[roots.length - 1][1].parent!;

            const expanded = roots[roots.length - 1][0];
            const inner = cellsOf(element).find(g => data(g).kind === "other" && data(g).node !== expanded)!;
            dispatch(jsDom, inner, "click");
            await waitForPromises(200);

            const info = roots[roots.length - 1][1];
            expect(info.kind).toEqual("other");
            expect(info.parent).toBe(parent);
            expect(info.parent!.id).not.toEqual(-1);

            // The root cell is still the parent, now with the count of the inner group.
            const root = cellNamed(element, parent.name);
            expect(data(root).part).toBe(roots[roots.length - 1][0]);
            expect(root.querySelector("text.secondary-label")!.textContent)
                .toEqual(`${data(inner).node.count} of ${parent.count}`);
        });

        it("should not expand a group when that is turned off", async() => {
            const jsDom = createTestDom();
            const element = jsDom.window.document.getElementById("visualization")!;

            const roots: string[] = [];
            const settings = new IcicleSettings();
            settings.groupMaxChildren = 2;
            settings.enableExpandOther = false;
            settings.rerootCallback = (d: DataNode) => roots.push(d.name);
            await createIcicle(jsDom, settings);

            dispatch(jsDom, cellsOf(element).find(g => data(g).kind === "other")!, "click");
            await waitForPromises(200);
            expect(roots).toEqual(["root"]);
        });

        it("should zoom with the keyboard, and offer no tab stops when clicks do not zoom", async() => {
            const jsDom = createTestDom();
            const element = jsDom.window.document.getElementById("visualization")!;

            const roots: string[] = [];
            const settings = new IcicleSettings();
            settings.rerootCallback = (d: DataNode) => roots.push(d.name);
            await createIcicle(jsDom, settings);

            const bacteria = cellNamed(element, "Bacteria");
            expect(bacteria.getAttribute("tabindex")).toEqual("0");
            expect(bacteria.getAttribute("role")).toEqual("button");

            const key = (target: Element, name: string) =>
                target.dispatchEvent(new jsDom.window.KeyboardEvent("keydown", { key: name, bubbles: true }));
            key(bacteria, "Enter");
            await waitForPromises(200);
            key(cellNamed(element, "Bacteria"), "Escape");
            await waitForPromises(200);
            expect(roots).toEqual(["root", "Bacteria", "root"]);

            const fixed = createTestDom();
            const still = new IcicleSettings();
            still.enableRerootOnClick = false;
            await createIcicle(fixed, still);
            const host = fixed.window.document.getElementById("visualization")!;
            expect(host.querySelector("[tabindex]")).toBeNull();
            expect(host.querySelector("[role=button]")).toBeNull();
        });
    });

    describe("at a narrow width", () => {
        it("should show only the levels that fit, mark the cells with hidden levels, and move with a zoom", async() => {
            const jsDom = createTestDom();
            const element = jsDom.window.document.getElementById("visualization")!;

            const shown: { visible: number[], all: number[] }[] = [];
            const settings = rankSettings();
            settings.minLevelSize = 120;
            settings.visibleLevelsCallback = (visible: number[], all: number[]) => shown.push({ visible, all });
            const icicle = await createIcicle(jsDom, settings);
            icicle.resize(390, 500);
            await waitForPromises(100);

            // 390 pixels hold three columns of 120.
            const last = shown[shown.length - 1];
            expect(last.visible).toHaveLength(3);
            expect(last.all.length).toBeGreaterThan(3);
            const widths = Array.from(element.querySelectorAll("g.header rect"))
                .map(r => Number(r.getAttribute("width")));
            expect(widths).toHaveLength(3);
            widths.forEach(w => expect(w + settings.cellGap).toBeGreaterThanOrEqual(120 - 1e-6));

            const marked = cellsOf(element).filter(g => data(g).hiddenLevels);
            expect(marked.length).toBeGreaterThan(0);
            marked.forEach(g => expect(g.getAttribute("aria-label")).toContain("more levels below"));
            expect(marked.some(g => g.querySelector("path.level-marker") !== null)).toBe(true);
            expect(cellsOf(element).filter(g => !data(g).hiddenLevels && g.querySelector("path.level-marker")))
                .toHaveLength(0);

            dispatch(jsDom, marked[0], "click");
            await waitForPromises(200);
            expect(shown[shown.length - 1].visible[0]).toBeGreaterThan(last.visible[0]);
        });

        it("should give columns sized after their labels at least the minimum", async() => {
            const jsDom = createTestDom();
            const element = jsDom.window.document.getElementById("visualization")!;
            const settings = rankSettings();
            settings.minLevelSize = 90;
            settings.enableLabelWidths = true;
            await createIcicle(jsDom, settings);

            const widths = Array.from(element.querySelectorAll("g.header rect"))
                .map(r => Number(r.getAttribute("width")));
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
            const jsDom = createTestDom();
            const element = jsDom.window.document.getElementById("visualization")!;
            const settings = new IcicleSettings();
            settings.autoResize = "width";
            const icicle = await createIcicle(jsDom, settings);

            expect(element.querySelector("svg")!.getAttribute("width")).toEqual("800");
            icicle.destroy();
            expect(element.children.length).toEqual(0);
        });

        it("should lay out a new width once per frame and keep the root, also after a detach", async() => {
            const fake = fakeResizeObservers();
            try {
                const jsDom = createTestDom();
                const element = jsDom.window.document.getElementById("visualization")!;
                const settings = new IcicleSettings();
                settings.autoResize = "width";
                const icicle = await createIcicle(jsDom, settings);
                icicle.reroot(2759, false);
                await waitForPromises(100);

                fake.report(0, 500);
                fake.report(0, 450);
                await waitForPromises(100);
                const svg = element.querySelector("svg")!;
                expect(svg.getAttribute("width")).toEqual("450");
                expect(svg.getAttribute("height")).toEqual("500");
                expect(cellsOf(element).some(g => data(g).node.name === "Bacteria")).toBe(false);

                // A detached element reports no size and keeps being followed.
                const parent = element.parentElement!;
                element.remove();
                fake.report(0, 0);
                parent.appendChild(element);
                fake.report(0, 600);
                await waitForPromises(100);
                expect(fake.observers[0].disconnected).toBe(false);
                expect(svg.getAttribute("width")).toEqual("600");
            } finally {
                fake.restore();
            }
        });

        it("should stop following an element that was cleared or taken over", async() => {
            const fake = fakeResizeObservers();
            try {
                const jsDom = createTestDom();
                const element = jsDom.window.document.getElementById("visualization")!;
                const settings = new IcicleSettings();
                settings.autoResize = "width";

                // Another visualization (or a new icicle) clears the element.
                await createIcicle(jsDom, settings);
                HostUtilities.clear(element);
                expect(fake.observers[0].disconnected).toBe(true);

                // An application empties the element itself.
                await createIcicle(jsDom, settings);
                element.innerHTML = "";
                fake.report(1, 300);
                await waitForPromises(100);
                expect(fake.observers[1].disconnected).toBe(true);
                expect(element.children.length).toEqual(0);
            } finally {
                fake.restore();
            }
        });
    });

    afterAll(async() => {
        await browser.close();
    });
});
