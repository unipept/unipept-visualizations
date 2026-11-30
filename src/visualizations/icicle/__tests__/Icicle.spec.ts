import { waitForCondition, waitForPromises } from "../../../test/TestUtils";
import TestConsts from "./../../../test/TestConsts";
import { createTestDom } from "../../../test/TestDom";
import IcicleSettings from "./../IcicleSettings";
import { JSDOM } from "jsdom";
import Icicle from "./../Icicle";
import DataNode from "./../../../DataNode";
import { describe, it, expect, beforeAll, afterAll } from "vitest";

import puppeteer from "puppeteer";
import taxonomyObject from "../../../test/resources/taxonomy.json";

const ranks = ["superkingdom", "kingdom", "phylum", "class", "order", "family", "genus", "species"];

describe("Icicle", () => {
    let browser: any;

    async function createIcicle(jsDom: JSDOM, settings: IcicleSettings): Promise<Icicle> {
        const element = jsDom.window.document.getElementById("visualization")!;

        settings.width = 800;
        settings.height = 500;
        settings.animationDuration = 0;

        const icicle = new Icicle(element, taxonomyObject, settings);

        await waitForCondition(() => cellsOf(element).length > 0 && !!element.querySelector("g.cell rect[width]"), 2000, 100);
        await waitForPromises(100);

        return icicle;
    }

    function cellsOf(element: HTMLElement): SVGGElement[] {
        return Array.from(element.querySelectorAll<SVGGElement>("g.cell"));
    }

    function cellNamed(element: HTMLElement, name: string): SVGGElement {
        const cell = cellsOf(element).find((g: any) => g.__data__.node.name === name);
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
        page.setViewport({
            width: 900,
            height: 600
        });

        await page.setContent(jsDom.serialize());
        return page.screenshot();
    }

    function rankSettings(): IcicleSettings {
        const settings = new IcicleSettings();
        settings.levelNames = ranks;
        settings.getLevel = d => ranks.indexOf(d.data.extra.rank);
        return settings;
    }

    beforeAll(async() => {
        browser = await puppeteer.launch();
    });

    it("should render an icicle with default settings", async() => {
        const jsDom = createTestDom();
        await createIcicle(jsDom, new IcicleSettings());

        const image = await makeScreenshot(jsDom);
        expect(image).toMatchImageSnapshot(TestConsts.resolveImageSnapshotFolder(__filename));
    });

    it("should render ranks as levels with headers and a highlighted node", async() => {
        const jsDom = createTestDom();
        const settings = rankSettings();
        settings.isHighlighted = (d: DataNode) => d.name === "Firmicutes";
        await createIcicle(jsDom, settings);

        const image = await makeScreenshot(jsDom);
        expect(image).toMatchImageSnapshot(TestConsts.resolveImageSnapshotFolder(__filename));
    });

    it("should render the levels from top to bottom in the vertical orientation", async() => {
        const jsDom = createTestDom();
        const settings = rankSettings();
        settings.orientation = "vertical";
        await createIcicle(jsDom, settings);

        const image = await makeScreenshot(jsDom);
        expect(image).toMatchImageSnapshot(TestConsts.resolveImageSnapshotFolder(__filename));
    });

    it("should let a cell cover the level its children skip", async() => {
        const jsDom = createTestDom();
        const element = jsDom.window.document.getElementById("visualization")!;
        await createIcicle(jsDom, rankSettings());

        // Bacteria has no kingdom below it, so its cell covers the kingdom column, which Metazoa starts in.
        const bacteria = cellNamed(element, "Bacteria").querySelector("rect")!;
        const eukaryota = cellNamed(element, "Eukaryota").querySelector("rect")!;
        const metazoa = cellNamed(element, "Metazoa").querySelector("rect")!;

        const right = (rect: Element) => Number(rect.getAttribute("x")) + Number(rect.getAttribute("width"));
        expect(right(bacteria)).toBeGreaterThan(right(metazoa) - 2);
        expect(right(eukaryota)).toBeLessThan(Number(metazoa.getAttribute("x")));

        // The root has no rank in the list, so it gets no cell.
        expect(cellsOf(element).some((g: any) => g.__data__.kind === "node" && g.__data__.node.name === "root")).toBe(false);
        const headers = Array.from(element.querySelectorAll("g.header text")).map(h => h.textContent!);
        expect(headers).toContain("PHYLUM");
        expect(headers.map(h => h.toLowerCase())).toContain("superkingdom");
    });

    it("should zoom into a clicked cell and back out when the root is clicked", async() => {
        const jsDom = createTestDom();
        const element = jsDom.window.document.getElementById("visualization")!;

        const roots: string[] = [];
        const clicks: string[] = [];
        const settings = new IcicleSettings();
        settings.rerootCallback = (d: DataNode) => roots.push(d.name);
        settings.clickCallback = (d: DataNode) => clicks.push(d.name);

        await createIcicle(jsDom, settings);
        expect(roots).toEqual(["root"]);

        dispatch(jsDom, cellNamed(element, "Bacteria"), "click");
        await waitForPromises(200);

        expect(roots).toEqual(["root", "Bacteria"]);
        expect(clicks).toEqual(["Bacteria"]);
        expect(cellsOf(element).some((g: any) => g.__data__.node.name === "Eukaryota")).toBe(false);
        const bacteria = cellNamed(element, "Bacteria").querySelector("rect")!;
        expect(Number(bacteria.getAttribute("height"))).toBeGreaterThan(490);

        dispatch(jsDom, cellNamed(element, "Bacteria"), "click");
        await waitForPromises(200);

        expect(roots).toEqual(["root", "Bacteria", "root"]);
        expect(cellsOf(element).some((g: any) => g.__data__.node.name === "Eukaryota")).toBe(true);
    });

    it("should zoom to a node by id and back with reset", async() => {
        const jsDom = createTestDom();
        const element = jsDom.window.document.getElementById("visualization")!;
        const icicle = await createIcicle(jsDom, new IcicleSettings());

        // Eukaryota
        icicle.reroot(2759);
        await waitForPromises(200);
        expect(cellsOf(element).some((g: any) => g.__data__.node.name === "Bacteria")).toBe(false);

        icicle.reset();
        await waitForPromises(200);
        expect(cellsOf(element).some((g: any) => g.__data__.node.name === "Bacteria")).toBe(true);
    });

    it("should mark the path to the hovered cell and call the mouse callbacks", async() => {
        const jsDom = createTestDom();
        const element = jsDom.window.document.getElementById("visualization")!;

        const events: string[] = [];
        const settings = new IcicleSettings();
        settings.mouseIn = (d: DataNode) => events.push("in " + d.name);
        settings.mouseOut = (d: DataNode) => events.push("out " + d.name);
        await createIcicle(jsDom, settings);

        dispatch(jsDom, cellNamed(element, "Metazoa"), "mouseover");
        const onPath = cellsOf(element).filter(g => g.classList.contains("on-path")).map((g: any) => g.__data__.node.name);
        expect(onPath.sort()).toEqual(["Eukaryota", "Metazoa", "root"]);
        expect(element.querySelector("svg")!.classList.contains("hovering")).toBe(true);

        dispatch(jsDom, cellNamed(element, "Metazoa"), "mouseout");
        expect(cellsOf(element).filter(g => g.classList.contains("on-path"))).toHaveLength(0);
        expect(events).toEqual(["in Metazoa", "out Metazoa"]);
    });

    it("should expand a group of small children into a view of its own and back", async() => {
        const jsDom = createTestDom();
        const element = jsDom.window.document.getElementById("visualization")!;

        const roots: DataNode[] = [];
        const settings = new IcicleSettings();
        settings.groupMaxChildren = 2;
        settings.otherLabel = "the rest";
        settings.rerootCallback = (d: DataNode) => roots.push(d);
        await createIcicle(jsDom, settings);

        // The group of the children of Firmicutes.
        const other = cellsOf(element).find((g: any) =>
            g.__data__.kind === "other" && g.__data__.node.extra.groupParent.name === "Firmicutes")!;
        expect(other).toBeDefined();
        const grouped: DataNode[] = (other as any).__data__.node.extra.grouped;
        expect(grouped.length).toBeGreaterThan(1);

        dispatch(jsDom, other, "click");
        await waitForPromises(200);

        // The callback gets the node made for the group, and the view shows what it holds.
        expect(roots[1].name).toEqual("the rest");
        expect(roots[1].extra.grouped).toEqual(grouped);
        const names = cellsOf(element).map((g: any) => g.__data__.node.name);
        expect(names).toContain(grouped[0].name);
        expect(names).not.toContain("Firmicutes");

        // The group is the root now, and a click on it goes back to the parent of the grouped nodes.
        const root = cellsOf(element).find((g: any) => g.__data__.node === roots[1])!;
        dispatch(jsDom, root, "click");
        await waitForPromises(200);
        expect(roots[2].name).toEqual("Firmicutes");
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

        dispatch(jsDom, cellsOf(element).find((g: any) => g.__data__.kind === "other")!, "click");
        await waitForPromises(200);
        expect(roots).toEqual(["root"]);
    });

    it("should say how many nodes a group holds in its tooltip", () => {
        const settings = new IcicleSettings();
        const group = new DataNode(-1, "other", [], 7, 0, { grouped: [{}, {}, {}] });
        expect(settings.getTooltipText(group)).toEqual("3 nodes, 7 hits");
    });

    it("should draw the remainder of a node and bridges over skipped levels when asked to", async() => {
        const jsDom = createTestDom();
        const element = jsDom.window.document.getElementById("visualization")!;
        const settings = rankSettings();
        settings.enableSelfCells = true;
        settings.enableBridgeCells = true;
        await createIcicle(jsDom, settings);

        const kinds = cellsOf(element).map((g: any) => g.__data__.kind);
        expect(kinds).toContain("self");
        expect(kinds).toContain("bridge");

        const self = cellsOf(element).find((g: any) => g.__data__.kind === "self")!;
        expect(self.querySelector("rect")!.style.fill).toMatch(/^url\(/);
        expect(self.getAttribute("tabindex")).toBeNull();
    });

    it("should zoom with the keyboard", async() => {
        const jsDom = createTestDom();
        const element = jsDom.window.document.getElementById("visualization")!;

        const roots: string[] = [];
        const settings = new IcicleSettings();
        settings.rerootCallback = (d: DataNode) => roots.push(d.name);
        await createIcicle(jsDom, settings);

        const bacteria = cellNamed(element, "Bacteria");
        expect(bacteria.getAttribute("tabindex")).toEqual("0");
        expect(bacteria.getAttribute("role")).toEqual("button");

        const key = (target: Element, name: string) => target.dispatchEvent(
            new jsDom.window.KeyboardEvent("keydown", { key: name, bubbles: true })
        );

        key(bacteria, "Enter");
        await waitForPromises(200);
        expect(roots).toEqual(["root", "Bacteria"]);

        key(cellNamed(element, "Bacteria"), "Escape");
        await waitForPromises(200);
        expect(roots).toEqual(["root", "Bacteria", "root"]);
    });

    it("should render named children at a minimum size", async() => {
        const jsDom = createTestDom();
        const settings = rankSettings();
        settings.minNodeSize = 18;
        settings.groupMaxChildren = 4;
        await createIcicle(jsDom, settings);

        const image = await makeScreenshot(jsDom);
        expect(image).toMatchImageSnapshot(TestConsts.resolveImageSnapshotFolder(__filename));
    });

    for (const orientation of ["horizontal", "vertical"] as const) {
        it(`should give named children the minimum size in the ${orientation} orientation`, async() => {
            const jsDom = createTestDom();
            const element = jsDom.window.document.getElementById("visualization")!;

            const settings = new IcicleSettings();
            settings.orientation = orientation;
            settings.minNodeSize = 18;
            settings.groupMaxChildren = 3;
            settings.cellGap = 0;
            await createIcicle(jsDom, settings);

            // Along the count axis: the height of a cell in the horizontal orientation, its width in the vertical one.
            const sizeOf = (g: Element) => Number(g.querySelector("rect")!.getAttribute(
                orientation === "horizontal" ? "height" : "width"
            ));
            // A named child is either to scale or enlarged to the minimum, and a group that gave up room keeps the
            // minimum.
            const cells = cellsOf(element) as any[];
            const enlarged = cells.filter(g => g.__data__.kind === "node" && g.__data__.scale > 1 + 1e-9);
            expect(enlarged.length).toBeGreaterThan(0);
            enlarged.forEach(g => expect(sizeOf(g)).toBeCloseTo(18, 6));
            cells.filter(g => g.__data__.kind === "node" && g.__data__.scale <= 1 + 1e-9)
                .forEach(g => expect(g.__data__.scale).toBeCloseTo(1, 9));
            cells.filter(g => g.__data__.kind === "other" && g.__data__.scale < 1)
                .forEach(g => expect(sizeOf(g)).toBeGreaterThanOrEqual(18 - 1e-6));

            const compressed = cellsOf(element).filter((g: any) => g.__data__.kind === "other" && g.__data__.scale < 1);
            expect(compressed.length).toBeGreaterThan(0);
            expect(settings.getTooltipText((compressed[0] as any).__data__.node)).toContain("not to scale");

            const marked = compressed.filter(g => g.querySelector("path.scale-mark")!.getAttribute("transform") !== null);
            expect(marked.length).toBeGreaterThan(0);
        });
    }

    describe("at a narrow width", () => {
        it("should show only the levels that fit, and mark the cells with hidden levels", async() => {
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
            expect(icicle.visibleLevels()).toEqual(last);
            expect(element.querySelectorAll("g.header").length).toEqual(3);

            // Every shown column is at least the minimum wide.
            const widths = Array.from(element.querySelectorAll("g.header rect")).map(r => Number(r.getAttribute("width")));
            widths.forEach(w => expect(w + settings.cellGap).toBeGreaterThanOrEqual(120 - 1e-6));

            const marked = cellsOf(element).filter((g: any) => g.__data__.hiddenLevels);
            expect(marked.length).toBeGreaterThan(0);
            marked.forEach(g => expect(g.getAttribute("aria-label")).toContain("more levels below"));
            // The marker itself needs a cell of at least 10 pixels.
            const roomy = marked.filter(g => Number(g.querySelector("rect")!.getAttribute("height")) >= 10);
            expect(roomy.length).toBeGreaterThan(0);
            roomy.forEach(g => expect(g.querySelector("path.level-marker")!.getAttribute("transform")).not.toBeNull());
            const firstMarked = (marked[0] as any).__data__;
            expect(settings.getTooltipText(firstMarked.node, { hiddenLevels: true })).toContain("more levels below");

            // Zooming into a marked cell moves the window down.
            dispatch(jsDom, marked[0], "click");
            await waitForPromises(200);
            expect(shown[shown.length - 1].visible[0]).toBeGreaterThan(last.visible[0]);
        });

        it("should show the same window in the vertical orientation along the height", async() => {
            const jsDom = createTestDom();
            const settings = rankSettings();
            settings.orientation = "vertical";
            settings.minLevelSize = 100;
            const icicle = await createIcicle(jsDom, settings);

            // 500 pixels of height hold five rows of 100.
            expect(icicle.visibleLevels().visible).toHaveLength(5);
        });

        it("should give weighted columns at least the minimum", async() => {
            const jsDom = createTestDom();
            const element = jsDom.window.document.getElementById("visualization")!;
            const settings = rankSettings();
            settings.minLevelSize = 90;
            settings.levelWeights = (level: number) => level === 2 ? 10 : 1;
            await createIcicle(jsDom, settings);

            const widths = Array.from(element.querySelectorAll("g.header rect")).map(r => Number(r.getAttribute("width")));
            expect(widths.length).toBeGreaterThan(2);
            widths.forEach(w => expect(w + settings.cellGap).toBeGreaterThanOrEqual(90 - 1e-6));
            // What is left after the minimums goes by weight, so mostly to level 2.
            const sorted = widths.slice().sort((a, b) => b - a);
            expect(sorted[0]).toBeGreaterThan(sorted[1] + 40);
        });
    });

    describe("following the size of its element", () => {
        it("should keep its size where there is no ResizeObserver", async() => {
            const jsDom = createTestDom();
            const element = jsDom.window.document.getElementById("visualization")!;
            const settings = new IcicleSettings();
            settings.autoResize = "width";
            const icicle = await createIcicle(jsDom, settings);

            expect(element.querySelector("svg")!.getAttribute("width")).toEqual("800");
            icicle.destroy();
            expect(element.children.length).toEqual(0);
        });

        it("should lay out a new width once per frame, keep the root, and stop after destroy", async() => {
            const observers: { callback: ResizeObserverCallback, disconnected: boolean }[] = [];
            class FakeResizeObserver {
                private readonly entry: { callback: ResizeObserverCallback, disconnected: boolean };
                constructor(callback: ResizeObserverCallback) {
                    this.entry = { callback, disconnected: false };
                    observers.push(this.entry);
                }
                observe() {
                    // The test reports sizes through the callback itself.
                }
                disconnect() {
                    this.entry.disconnected = true;
                }
            }
            const original = (globalThis as any).ResizeObserver;
            (globalThis as any).ResizeObserver = FakeResizeObserver;

            try {
                const jsDom = createTestDom();
                const element = jsDom.window.document.getElementById("visualization")!;
                const roots: string[] = [];
                const settings = new IcicleSettings();
                settings.autoResize = "width";
                settings.rerootCallback = (d: DataNode) => roots.push(d.name);
                const icicle = await createIcicle(jsDom, settings);
                expect(observers).toHaveLength(1);

                icicle.reroot(2759, false);
                await waitForPromises(100);

                const report = (width: number) => observers[0].callback(
                    [{ contentRect: { width, height: 300 } } as unknown as ResizeObserverEntry],
                    {} as ResizeObserver
                );
                report(500);
                report(450);
                await waitForPromises(100);

                const svg = element.querySelector("svg")!;
                expect(svg.getAttribute("width")).toEqual("450");
                // The height stays, and so does the root.
                expect(svg.getAttribute("height")).toEqual("500");
                expect(cellsOf(element).some((g: any) => g.__data__.node.name === "Bacteria")).toBe(false);
                expect(roots).toEqual(["root"]);

                // A new icicle on the same element stops the old one from following it.
                await createIcicle(jsDom, settings);
                expect(observers[0].disconnected).toBe(true);
                expect(observers[1].disconnected).toBe(false);
            } finally {
                (globalThis as any).ResizeObserver = original;
            }
        });
    });

    it("should not let the gap hide thin cells", async() => {
        const jsDom = createTestDom();
        const element = jsDom.window.document.getElementById("visualization")!;

        const settings = new IcicleSettings();
        settings.cellGap = 3;
        await createIcicle(jsDom, settings);

        const rects = Array.from(element.querySelectorAll("g.cell > rect"));
        const sizes = rects.map(r => Math.min(Number(r.getAttribute("width")), Number(r.getAttribute("height"))));
        // The taxonomy has cells of 2 to 3 pixels at this height, which a gap of 3 would otherwise take away.
        expect(sizes.some(size => size < 3)).toBe(true);
        expect(sizes.every(size => size > 0)).toBe(true);
    });

    it("should keep thin cells square", async() => {
        const jsDom = createTestDom();
        const element = jsDom.window.document.getElementById("visualization")!;

        const settings = new IcicleSettings();
        settings.cornerRadius = 12;
        await createIcicle(jsDom, settings);

        for (const rect of Array.from(element.querySelectorAll("g.cell > rect"))) {
            const side = Math.min(Number(rect.getAttribute("width")), Number(rect.getAttribute("height")));
            const radius = Number(rect.getAttribute("rx"));
            expect(radius).toBeLessThanOrEqual(side / 4 + 1e-9);
            if (side < 4) {
                expect(radius).toEqual(0);
            }
        }
    });

    it("should follow a new size", async() => {
        const jsDom = createTestDom();
        const element = jsDom.window.document.getElementById("visualization")!;
        const icicle = await createIcicle(jsDom, new IcicleSettings());

        icicle.resize(400, 300);
        await waitForPromises(200);

        const svg = element.querySelector("svg")!;
        expect(svg.getAttribute("width")).toEqual("400");
        expect(svg.getAttribute("height")).toEqual("300");
        expect(Number(cellNamed(element, "root").querySelector("rect")!.getAttribute("height"))).toBeLessThanOrEqual(300);
    });

    it("should replace the previous icicle when constructed again on the same element", async() => {
        const jsDom = createTestDom();
        await createIcicle(jsDom, new IcicleSettings());

        const element = jsDom.window.document.getElementById("visualization")!;
        const cells = cellsOf(element).length;
        const styles = jsDom.window.document.head.getElementsByTagName("style").length;

        await createIcicle(jsDom, new IcicleSettings());

        expect(cellsOf(element).length).toEqual(cells);
        expect(element.children.length).toEqual(1);
        expect(jsDom.window.document.head.getElementsByTagName("style").length).toEqual(styles);
        expect(element.className.split(/\s+/).filter((name: string) => name === "icicle")).toHaveLength(1);
    });

    it("should show a tooltip inside the element it renders in when that is the tooltip container", async() => {
        const jsDom = createTestDom();
        const element = jsDom.window.document.getElementById("visualization")!;

        const settings = new IcicleSettings();
        settings.tooltipContainer = element;
        await createIcicle(jsDom, settings);

        cellNamed(element, "Bacteria").dispatchEvent(new jsDom.window.MouseEvent("mouseover", {
            view: jsDom.window as unknown as Window,
            bubbles: true,
            clientX: 100,
            clientY: 50
        }));

        const tooltip = element.querySelector(".tip") as HTMLElement;
        expect(tooltip).not.toBeNull();
        expect(tooltip.style.visibility).toEqual("visible");
    });

    afterAll(async() => {
        await browser.close();
    });
});
