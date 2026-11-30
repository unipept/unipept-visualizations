import { describe, it, expect } from "vitest";
import { DataNodeLike } from "./../../../DataNode";
import DataNode from "./../../../DataNode";
import IciclePreprocessor from "./../IciclePreprocessor";
import IcicleLayout, { IcicleCell, IcicleLayoutOptions, IcicleView } from "./../IcicleLayout";
import taxonomyObject from "../../../test/resources/taxonomy.json";
import * as fs from "fs";

/**
 * Levels of the nodes, keyed on name. Nodes that are absent get no cell.
 */
function layoutFor(data: DataNodeLike, levels: Record<string, number>, options: Partial<IcicleLayoutOptions> = {}) {
    const root = new IciclePreprocessor().preprocessData(data);
    const layout = new IcicleLayout({
        levelOf: (node: DataNode) => levels[node.name] ?? null,
        compare: (a: DataNode, b: DataNode) => b.count - a.count,
        enableGrouping: false,
        groupMinShare: 0,
        groupMaxChildren: Infinity,
        otherLabel: "other",
        maxLevels: undefined,
        hideEmptyLevels: true,
        showSelf: false,
        showBridges: false,
        ...options
    });

    return { root, layout };
}

function cellNamed(cells: IcicleCell[], name: string): IcicleCell {
    const cell = cells.find(c => c.node.name === name);
    expect(cell).toBeDefined();
    return cell!;
}

const tree: DataNodeLike = {
    name: "root", count: 100, selfCount: 10, children: [
        { name: "a", count: 30, selfCount: 30 },
        { name: "b", count: 60, selfCount: 0, children: [
            { name: "b1", count: 45, selfCount: 45 },
            { name: "b2", count: 15, selfCount: 15 }
        ] }
    ]
};

const depths = { root: 0, a: 1, b: 1, b1: 2, b2: 2 };

describe("IcicleLayout", () => {
    it("should divide the extent of a node over its children when the remainder has no cell", () => {
        const { root, layout } = layoutFor(tree, depths);
        const view = layout.compute(root);

        expect(view.levels).toEqual([0, 1, 2]);
        expect(cellNamed(view.cells, "root")).toMatchObject({ from: 0, to: 1, startLevel: 0, endLevel: 0 });

        // Sorted by count: b before a. The self count of the root (10 of 100) takes no room.
        expect(cellNamed(view.cells, "b").from).toBeCloseTo(0);
        expect(cellNamed(view.cells, "b").to).toBeCloseTo(60 / 90);
        expect(cellNamed(view.cells, "a").from).toBeCloseTo(60 / 90);
        expect(cellNamed(view.cells, "a").to).toBeCloseTo(1);

        expect(cellNamed(view.cells, "b1").to).toBeCloseTo(0.5);
        expect(cellNamed(view.cells, "b2").to).toBeCloseTo(60 / 90);
    });

    it("should keep room for the remainder of a node when it gets a self cell", () => {
        const { root, layout } = layoutFor(tree, depths, { showSelf: true });
        const view = layout.compute(root);

        expect(cellNamed(view.cells, "b").to).toBeCloseTo(0.6);
        expect(cellNamed(view.cells, "a").from).toBeCloseTo(0.6);
        expect(cellNamed(view.cells, "a").to).toBeCloseTo(0.9);
    });

    it("should link every cell to the cell of its parent", () => {
        const { root, layout } = layoutFor(tree, depths);
        const view = layout.compute(root);

        expect(cellNamed(view.cells, "b1").parent).toBe(cellNamed(view.cells, "b"));
        expect(cellNamed(view.cells, "b").parent).toBe(cellNamed(view.cells, "root"));
        expect(cellNamed(view.cells, "root").parent).toBeNull();
    });

    it("should follow a custom sort order", () => {
        const { root, layout } = layoutFor(tree, depths, {
            compare: (a: DataNode, b: DataNode) => a.name.localeCompare(b.name)
        });
        const view = layout.compute(root);

        expect(cellNamed(view.cells, "a").from).toBeCloseTo(0);
        expect(cellNamed(view.cells, "b").from).toBeCloseTo(30 / 90);
    });

    it("should let a cell cover the levels that the hierarchy skips below it", () => {
        const { root, layout } = layoutFor(tree, { root: 0, a: 1, b: 1, b1: 3, b2: 3 }, { hideEmptyLevels: false });
        const view = layout.compute(root);

        expect(view.levels).toEqual([0, 1, 2, 3]);
        expect(cellNamed(view.cells, "b")).toMatchObject({ startLevel: 1, endLevel: 2 });
        expect(cellNamed(view.cells, "a")).toMatchObject({ startLevel: 1, endLevel: 1 });
        expect(cellNamed(view.cells, "b1")).toMatchObject({ startLevel: 3, endLevel: 3 });
    });

    it("should stop a cell at the first level of its children when they start at different levels", () => {
        const data: DataNodeLike = {
            name: "root", count: 10, selfCount: 0, children: [
                { name: "x", count: 6, selfCount: 6 },
                { name: "y", count: 4, selfCount: 4 }
            ]
        };
        const { root, layout } = layoutFor(data, { root: 0, x: 1, y: 3 }, { hideEmptyLevels: false });
        const view = layout.compute(root);

        expect(cellNamed(view.cells, "root").endLevel).toEqual(0);
        expect(cellNamed(view.cells, "y").startLevel).toEqual(3);
    });

    it("should hide levels at which no cell starts", () => {
        const { root, layout } = layoutFor(tree, { root: 0, a: 2, b: 2, b1: 5, b2: 5 });
        const view = layout.compute(root);

        expect(view.levels).toEqual([0, 2, 5]);
        expect(cellNamed(view.cells, "root").endLevel).toEqual(1);
        expect(cellNamed(view.cells, "b").endLevel).toEqual(4);
    });

    it("should place the children of a node without a level in the extent of that node", () => {
        const { root, layout } = layoutFor(tree, { a: 1, b: 1, b1: 2, b2: 2 });
        const view = layout.compute(root);

        expect(view.cells.map(c => c.node.name)).not.toContain("root");
        expect(view.levels).toEqual([1, 2]);
        expect(cellNamed(view.cells, "b").parent).toBeNull();
    });

    it("should limit the number of levels from the level of the root", () => {
        const { root, layout } = layoutFor(tree, depths, { maxLevels: 2 });
        const view = layout.compute(root);

        expect(view.levels).toEqual([0, 1]);
        expect(view.cells.map(c => c.node.name).sort()).toEqual(["a", "b", "root"]);
    });

    it("should merge small children into one cell after the others", () => {
        const data: DataNodeLike = {
            name: "root", count: 100, selfCount: 0, children: [
                { name: "big", count: 90, selfCount: 90 },
                { name: "s1", count: 3, selfCount: 3 },
                { name: "s2", count: 4, selfCount: 4 },
                { name: "s3", count: 3, selfCount: 3 }
            ]
        };
        const { root, layout } = layoutFor(data, { root: 0, big: 1, s1: 1, s2: 1, s3: 1 }, {
            enableGrouping: true,
            groupMinShare: 0.05
        });
        const view = layout.compute(root);

        const other = view.cells.find(c => c.kind === "other")!;
        expect(other).toBeDefined();
        expect(other.node.name).toEqual("other");
        expect(other.node.count).toEqual(10);
        expect(other.node.extra.grouped.map((n: DataNode) => n.name)).toEqual(["s2", "s1", "s3"]);
        expect(other.startLevel).toEqual(1);
        expect(other.from).toBeCloseTo(0.9);
        expect(other.to).toBeCloseTo(1);
        expect(view.cells.map(c => c.node.name)).not.toContain("s1");
    });

    it("should line a group up with its siblings and let it cover the levels after it", () => {
        const data: DataNodeLike = {
            name: "root", count: 100, selfCount: 0, children: [
                { name: "x", count: 90, selfCount: 0, children: [{ name: "x1", count: 90, selfCount: 90 }] },
                { name: "y", count: 6, selfCount: 6 },
                { name: "z", count: 4, selfCount: 4 }
            ]
        };
        // The grouped nodes start two levels later than their sibling.
        const { root, layout } = layoutFor(data, { root: 0, x: 1, x1: 2, y: 3, z: 3 }, {
            enableGrouping: true,
            groupMinShare: 0.1,
            hideEmptyLevels: false
        });
        const view = layout.compute(root);

        const other = view.cells.find(c => c.kind === "other")!;
        expect(other.startLevel).toEqual(1);
        expect(other.endLevel).toEqual(2);
        expect(view.levels).toEqual([0, 1, 2]);
    });

    it("should merge children that are too small to draw into the group", () => {
        const data: DataNodeLike = {
            name: "root", count: 100, selfCount: 0, children: [
                { name: "big", count: 98, selfCount: 98 },
                { name: "s1", count: 1, selfCount: 1 },
                { name: "s2", count: 1, selfCount: 1 }
            ]
        };
        const { root, layout } = layoutFor(data, { root: 0, big: 1, s1: 1, s2: 1 }, { enableGrouping: true });
        const view = layout.compute(root, 0.015);

        const other = view.cells.find(c => c.kind === "other")!;
        expect(other.node.count).toEqual(2);
        expect(other.from).toBeCloseTo(0.98);
    });

    it("should give the remainder of a node a self cell up to the last level", () => {
        const { root, layout } = layoutFor(tree, depths, { showSelf: true });
        const view = layout.compute(root);

        const self = view.cells.filter(c => c.kind === "self");
        expect(self).toHaveLength(1);
        expect(self[0].parent).toBe(cellNamed(view.cells, "root"));
        expect(self[0].node.extra.selfOf).toBe(root);
        expect(self[0].node.count).toEqual(10);
        expect(self[0]).toMatchObject({ startLevel: 1, endLevel: 2 });
        expect(self[0].from).toBeCloseTo(0.9);
        expect(self[0].to).toBeCloseTo(1);
    });

    it("should bridge the levels between a parent and a child that starts later than its siblings", () => {
        const data: DataNodeLike = {
            name: "root", count: 10, selfCount: 0, children: [
                { name: "x", count: 6, selfCount: 6 },
                { name: "y", count: 4, selfCount: 4 }
            ]
        };
        const { root, layout } = layoutFor(data, { root: 0, x: 1, y: 3 }, { hideEmptyLevels: false, showBridges: true });
        const view = layout.compute(root);

        const bridges = view.cells.filter(c => c.kind === "bridge");
        expect(bridges).toHaveLength(1);
        expect(bridges[0]).toMatchObject({ startLevel: 1, endLevel: 2, node: root });
        expect(bridges[0].from).toBeCloseTo(0.6);
    });

    it("should lay out a group as a root, with the nodes it holds", () => {
        const data: DataNodeLike = {
            name: "root", count: 100, selfCount: 0, children: [
                { name: "big", count: 90, selfCount: 90 },
                { name: "s1", count: 6, selfCount: 0, children: [{ name: "s1a", count: 6, selfCount: 6 }] },
                { name: "s2", count: 4, selfCount: 4 }
            ]
        };
        const { root, layout } = layoutFor(data, { root: 0, big: 1, s1: 1, s2: 1, s1a: 2 }, {
            enableGrouping: true,
            groupMinShare: 0.1
        });

        const other = layout.compute(root).cells.find(c => c.kind === "other")!;
        // The nodes in a group are not drawn while the group is not the root.
        expect(layout.compute(root).cells.map(c => c.node.name)).not.toContain("s1a");
        expect(layout.groupParentOf(other.node)).toBe(root);

        const view = layout.compute(other.node);
        expect(view.rootKey).toEqual(other.key);
        expect(cellNamed(view.cells, "other")).toMatchObject({ kind: "other", startLevel: 0, endLevel: 0, from: 0, to: 1 });
        expect(cellNamed(view.cells, "s1").from).toBeCloseTo(0);
        expect(cellNamed(view.cells, "s1").to).toBeCloseTo(0.6);
        expect(cellNamed(view.cells, "s1a").startLevel).toEqual(2);
        expect(view.cells.map(c => c.node.name)).not.toContain("big");
    });

    it("should show more than a group when that group is expanded", () => {
        // Every child is below the minimum share, of the parent and of the group alike.
        const children = Array.from({ length: 40 }, (_v, i) => ({ name: `c${i}`, count: 1, selfCount: 1 }));
        const data: DataNodeLike = { name: "root", count: 40, selfCount: 0, children };
        const levels: Record<string, number> = { root: 0 };
        children.forEach(c => levels[c.name] = 1);

        const { root, layout } = layoutFor(data, levels, { enableGrouping: true, groupMinShare: 0.05, groupMaxChildren: 6 });

        let view = layout.compute(root);
        expect(view.cells.filter(c => c.kind === "node" && c.node !== root)).toHaveLength(6);

        // Each expansion shows six more nodes, until no group is left.
        let other = view.cells.find(c => c.kind === "other");
        let steps = 0;
        while (other) {
            view = layout.compute(other.node);
            expect(view.cells.filter(c => c.kind === "node").length).toBeGreaterThan(0);
            other = view.cells.find(c => c.kind === "other" && c.node !== view.root);
            steps++;
        }
        expect(steps).toEqual(6);
    });

    it("should place a group directly after the last named child of its parent, in every view", () => {
        const root = new IciclePreprocessor().preprocessData(taxonomyObject);
        const parents = new Map<DataNode, DataNode>();
        const depths = new Map<DataNode, number>();
        const walk = (node: DataNode, depth: number) => {
            depths.set(node, depth);
            node.children.forEach(c => {
                parents.set(c, node);
                walk(c, depth + 1);
            });
        };
        walk(root, 0);

        const layout = new IcicleLayout({
            levelOf: (node: DataNode) => depths.get(node) ?? null,
            compare: (a: DataNode, b: DataNode) => b.count - a.count,
            enableGrouping: true,
            groupMinShare: 0,
            groupMaxChildren: 3,
            otherLabel: "other",
            maxLevels: undefined,
            hideEmptyLevels: true,
            showSelf: false,
            showBridges: false
        });

        const check = (view: IcicleView) => {
            const others = view.cells.filter(c => c.kind === "other" && c.node !== view.root);
            for (const other of others) {
                const groupParent: DataNode = other.node.extra.groupParent;
                const named = view.cells.filter(c => c.kind === "node" && c.node !== view.root &&
                    (parents.get(c.node) === groupParent || groupParent.children.includes(c.node)));
                // Nothing of the parent comes after its group, and the group follows its last named child directly.
                const lastNamed = Math.max(...named.map(c => c.to));
                expect(named.every(c => c.to <= other.from + 1e-9)).toBe(true);
                if (named.length > 0) {
                    expect(other.from).toBeCloseTo(lastNamed, 9);
                }
            }
            return others;
        };

        // A minimum extent of half a percent also sends the children too small to draw to the group.
        const minExtent = 0.005;
        const others = check(layout.compute(root, minExtent));
        expect(others.length).toBeGreaterThan(0);

        const bacteria = root.children.find(c => c.name === "Bacteria")!;
        check(layout.compute(bacteria, minExtent));

        let group = others.find(o => o.node.extra.grouped.length > 3)!;
        expect(group).toBeDefined();
        let steps = 0;
        while (group && steps < 10) {
            const view = layout.compute(group.node, minExtent);
            group = check(view).find(o => o.node.extra.grouped.length > 1)!;
            steps++;
        }
    });

    describe("with a last level", () => {
        const deep: DataNodeLike = {
            name: "root", count: 10, selfCount: 0, children: [
                { name: "a", count: 6, selfCount: 0, children: [
                    { name: "a1", count: 6, selfCount: 0, children: [{ name: "a11", count: 6, selfCount: 6 }] }
                ] },
                { name: "b", count: 3, selfCount: 3 },
                // c skips level 2.
                { name: "c", count: 1, selfCount: 0, children: [{ name: "c1", count: 1, selfCount: 1 }] }
            ]
        };
        const deepLevels = { root: 0, a: 1, a1: 2, a11: 3, b: 1, c: 1, c1: 3 };

        it("should show every level without a limit", () => {
            const { root, layout } = layoutFor(deep, deepLevels, { hideEmptyLevels: false });
            const view = layout.compute(root);

            expect(view.levels).toEqual([0, 1, 2, 3]);
            expect(view.cells.some(c => c.hiddenLevels)).toBe(false);
        });

        it("should end at the last level and mark the nodes with hidden levels", () => {
            const { root, layout } = layoutFor(deep, deepLevels, { hideEmptyLevels: false });
            const view = layout.compute(root, 0, 0, 1);

            expect(view.levels).toEqual([0, 1]);
            expect(view.cells.map(c => c.node.name).sort()).toEqual(["a", "b", "c", "root"]);
            // a and c have descendants after level 1; b is a leaf, and the root shows its children.
            expect(view.cells.filter(c => c.hiddenLevels).map(c => c.node.name).sort()).toEqual(["a", "c"]);
        });

        it("should clip a cell that covers skipped levels at the last level", () => {
            const { root, layout } = layoutFor(deep, deepLevels, { hideEmptyLevels: false });
            const view = layout.compute(root, 0, 0, 2);

            // c covers level 2, which its child skips, and ends there.
            expect(cellNamed(view.cells, "c")).toMatchObject({ startLevel: 1, endLevel: 2, hiddenLevels: true });
            expect(cellNamed(view.cells, "a1").hiddenLevels).toBe(true);
        });

        it("should move the window with the root", () => {
            const { root, layout } = layoutFor(deep, deepLevels, { hideEmptyLevels: false });
            const a = root.children.find(c => c.name === "a")!;
            const view = layout.compute(a, 0, 0, 2);

            expect(view.levels).toEqual([1, 2]);
            expect(cellNamed(view.cells, "a1").hiddenLevels).toBe(true);
            expect(layout.compute(a).levels).toEqual([1, 2, 3]);
        });

        it("should apply together with the maximum number of levels", () => {
            const { root, layout } = layoutFor(deep, deepLevels, { hideEmptyLevels: false, maxLevels: 2 });

            expect(layout.compute(root, 0, 0, 2).levels).toEqual([0, 1]);
            expect(layout.compute(root, 0, 0, 0).levels).toEqual([0]);
        });

        it("should never mark a group or a leaf", () => {
            const { root, layout } = layoutFor(deep, deepLevels, {
                hideEmptyLevels: false,
                enableGrouping: true,
                groupMaxChildren: 1
            });
            const view = layout.compute(root, 0, 0, 1);

            const other = view.cells.find(c => c.kind === "other")!;
            expect(other.hiddenLevels).toBe(false);
            expect(view.cells.filter(c => c.hiddenLevels).map(c => c.node.name)).toEqual(["a"]);
        });
    });

    describe("filling the view", () => {
        // small.json and large.json use the format of the Unipept API, with the counts under `data`.
        const fromApiFormat = (node: any): DataNodeLike => ({
            id: node.id,
            name: node.name,
            count: node.data.count,
            selfCount: node.data.self_count,
            extra: { rank: node.rank ?? node.data.rank },
            children: (node.children ?? []).map(fromApiFormat)
        });
        const read = (file: string): DataNodeLike => {
            const data = JSON.parse(fs.readFileSync(`examples/data/${file}`, "utf8"));
            return data.data ? fromApiFormat(data) : data;
        };
        const fixtures: Record<string, DataNodeLike> = {
            "taxonomy (test resource)": taxonomyObject,
            "small.json": read("small.json"),
            "large.json": read("large.json"),
            "flare.json": read("flare.json"),
            "peptide-mdgteyiivk.json": read("peptide-mdgteyiivk.json"),
            "peptide-aalter.json": read("peptide-aalter.json")
        };
        const settings = [
            { enableGrouping: true, minExtent: 2 / 500, minNodeExtent: 0 },
            { enableGrouping: true, minExtent: 2 / 500, minNodeExtent: 18 / 500 },
            { enableGrouping: false, minExtent: 0, minNodeExtent: 0 },
            { enableGrouping: false, minExtent: 0, minNodeExtent: 18 / 500 }
        ];

        /**
         * The cells of the children of the root, sorted along the count axis, have to run from 0 to 1 without a gap.
         */
        const expectFilled = (view: IcicleView, label: string) => {
            const rootCell = view.cells.find(c => c.node === view.root) ?? null;
            const children = view.cells
                .filter(c => c.parent === rootCell && c !== rootCell && (c.kind === "node" || c.kind === "other"))
                .sort((a, b) => a.from - b.from);
            if (children.length === 0) {
                return;
            }
            let position = 0;
            for (const child of children) {
                expect(child.from, label).toBeCloseTo(position, 9);
                position = child.to;
            }
            expect(position, label).toBeCloseTo(1, 9);
        };

        for (const [name, data] of Object.entries(fixtures)) {
            it(`should fill the extent of the root with its children in every view of ${name}`, () => {
                const root = new IciclePreprocessor().preprocessData(data);
                const depths = new Map<DataNode, number>();
                const walk = (node: DataNode, depth: number) => {
                    depths.set(node, depth);
                    node.children.forEach(c => walk(c, depth + 1));
                };
                walk(root, 0);

                // The root, each of its children with children, and the deepest node along the largest children.
                const views: DataNode[] = [root, ...root.children.filter(c => c.children.length > 0)];
                let deep = root;
                while (deep.children.some(c => c.children.length > 0)) {
                    deep = deep.children.filter(c => c.children.length > 0).sort((a, b) => b.count - a.count)[0];
                }
                views.push(deep);

                for (const option of settings) {
                    const layout = new IcicleLayout({
                        levelOf: (node: DataNode) => depths.get(node) ?? null,
                        compare: (a: DataNode, b: DataNode) => b.count - a.count,
                        enableGrouping: option.enableGrouping,
                        groupMinShare: 0.02,
                        groupMaxChildren: 6,
                        otherLabel: "other",
                        maxLevels: undefined,
                        hideEmptyLevels: true,
                        showSelf: false,
                        showBridges: false
                    });
                    for (const node of views) {
                        expectFilled(
                            layout.compute(node, option.minExtent, option.minNodeExtent),
                            `${name}, ${node.name}, ${JSON.stringify(option)}`
                        );
                    }
                }
            });
        }
    });

    describe("with a minimum node extent", () => {
        const flat = (counts: number[], selfCount: number = 0): DataNodeLike => ({
            name: "root",
            count: counts.reduce((a, b) => a + b, 0) + selfCount,
            selfCount,
            children: counts.map((count, i) => ({ name: `c${i}`, count, selfCount: count }))
        });
        const flatLevels = (n: number) => {
            const levels: Record<string, number> = { root: 0 };
            for (let i = 0; i < n; i++) {
                levels[`c${i}`] = 1;
            }
            return levels;
        };
        const extentOf = (cell: IcicleCell) => cell.to - cell.from;
        const childrenOfRoot = (cells: IcicleCell[]) => cells.filter(c => c.startLevel === 1 && c.kind !== "self");

        it("should keep a parent to scale when every named child is large enough", () => {
            const { root, layout } = layoutFor(flat([50, 30, 20]), flatLevels(3));
            const view = layout.compute(root, 0, 0.1);

            expect(childrenOfRoot(view.cells).map(extentOf)).toEqual([0.5, 0.3, 0.2].map(x => expect.closeTo(x, 9)));
            expect(view.cells.every(c => c.scale === 1)).toBe(true);
        });

        it("should never take room from the larger children", () => {
            // No group and no remainder: nothing pays for the small children, so everything stays to scale.
            const { root, layout } = layoutFor(flat([50, 30, 10, 5, 5]), flatLevels(5));
            const view = layout.compute(root, 0, 0.08);

            expect(childrenOfRoot(view.cells).map(extentOf))
                .toEqual([0.5, 0.3, 0.1, 0.05, 0.05].map(x => expect.closeTo(x, 9)));
        });

        it("should take the room from the group first, down to the minimum", () => {
            const { root, layout } = layoutFor(flat([60, 20, 5, 5, 5, 5]), flatLevels(6), {
                enableGrouping: true,
                groupMaxChildren: 3
            });
            const view = layout.compute(root, 0, 0.1);
            const cells = childrenOfRoot(view.cells);

            expect(cells.map(c => c.node.name)).toEqual(["c0", "c1", "c2", "other"]);
            expect(extentOf(cells[0])).toBeCloseTo(0.6);
            expect(extentOf(cells[1])).toBeCloseTo(0.2);
            expect(extentOf(cells[2])).toBeCloseTo(0.1);
            expect(extentOf(cells[3])).toBeCloseTo(0.1);
            expect(cells[3].scale).toBeCloseTo(0.1 / 0.15);
            expect(cells[3].node.extra.notToScale).toBe(true);
            // The count of the group is the real count.
            expect(cells[3].node.count).toEqual(15);
        });

        it("should take the room from the remainder of the parent after the group", () => {
            const { root, layout } = layoutFor(flat([70, 2], 28), flatLevels(2), { showSelf: true });
            const view = layout.compute(root, 0, 0.1);
            const cells = childrenOfRoot(view.cells);

            expect(extentOf(cells[0])).toBeCloseTo(0.7);
            expect(extentOf(cells[1])).toBeCloseTo(0.1);
            const self = view.cells.find(c => c.kind === "self")!;
            expect(self.from).toBeCloseTo(0.8);
            expect(self.to).toBeCloseTo(1);
        });

        it("should give the minimum to fewer children, largest first, and group the rest", () => {
            const { root, layout } = layoutFor(flat([10, 9, 8, 7, 6, 5, 4, 3, 2, 1]), flatLevels(10), {
                enableGrouping: true
            });
            const view = layout.compute(root, 0, 0.25);
            const cells = childrenOfRoot(view.cells);

            expect(cells.map(c => c.node.name)).toEqual(["c0", "c1", "c2", "other"]);
            cells.forEach(c => expect(extentOf(c)).toBeGreaterThanOrEqual(0.25 - 1e-9));
            expect(cells[3].node.extra.grouped).toHaveLength(7);
            expect(cells[3].to).toBeCloseTo(1);
        });

        it("should only use the remainder of the parent without grouping", () => {
            const { root, layout } = layoutFor(flat([60, 2, 1], 37), flatLevels(3), { showSelf: true });
            const view = layout.compute(root, 0, 0.1);
            const extents = childrenOfRoot(view.cells).map(extentOf);

            // Both small children are paid for by the remainder; the large one stays to scale.
            expect(extents).toEqual([0.6, 0.1, 0.1].map(x => expect.closeTo(x, 9)));
            expect(view.cells.find(c => c.kind === "self")!.from).toBeCloseTo(0.8);
        });

        it("should lay out the subtree of an enlarged child within its extent, at every level", () => {
            const data: DataNodeLike = {
                name: "root", count: 100, selfCount: 0, children: [
                    { name: "big", count: 80, selfCount: 80 },
                    { name: "small", count: 5, selfCount: 0, children: [
                        { name: "s1", count: 4, selfCount: 4 },
                        { name: "s2", count: 1, selfCount: 1 }
                    ] },
                    { name: "g1", count: 5, selfCount: 5 },
                    { name: "g2", count: 5, selfCount: 5 },
                    { name: "g3", count: 5, selfCount: 5 }
                ]
            };
            const { root, layout } = layoutFor(data, { root: 0, big: 1, small: 1, g1: 1, g2: 1, g3: 1, s1: 2, s2: 2 }, {
                enableGrouping: true,
                groupMaxChildren: 2,
                compare: (a: DataNode, b: DataNode) => b.count - a.count || (a.name === "small" ? -1 : 1)
            });
            const view = layout.compute(root, 0, 0.1);

            // "small" gets the minimum from the group, and its children divide that extent to scale.
            const small = cellNamed(view.cells, "small");
            expect(extentOf(small)).toBeCloseTo(0.1);
            expect(small.scale).toBeCloseTo(2);
            expect(cellNamed(view.cells, "s1").from).toBeCloseTo(small.from);
            expect(extentOf(cellNamed(view.cells, "s1"))).toBeCloseTo(0.08);
            expect(cellNamed(view.cells, "s2").to).toBeCloseTo(small.to);
            expect(extentOf(view.cells.find(c => c.kind === "other")!)).toBeCloseTo(0.1);
        });

        it("should never let children take more than their parent", () => {
            const children = Array.from({ length: 5 }, (_v, i) => ({ name: `d${i}`, count: 1, selfCount: 1 }));
            const data: DataNodeLike = {
                name: "root", count: 100, selfCount: 0, children: [
                    { name: "big", count: 95, selfCount: 95 },
                    { name: "small", count: 5, selfCount: 0, children }
                ]
            };
            const levels: Record<string, number> = { root: 0, big: 1, small: 1 };
            children.forEach(c => levels[c.name] = 2);
            const { root, layout } = layoutFor(data, levels, { enableGrouping: true, groupMaxChildren: 6 });
            const view = layout.compute(root, 0, 0.3);

            const small = cellNamed(view.cells, "small");
            const below = view.cells.filter(c => c.startLevel === 2);
            expect(below.length).toBeGreaterThan(0);
            below.forEach(c => {
                expect(c.from).toBeGreaterThanOrEqual(small.from - 1e-9);
                expect(c.to).toBeLessThanOrEqual(small.to + 1e-9);
            });
        });

        it("should apply the minimum again after a zoom and inside an expanded group", () => {
            const genus: DataNodeLike = flat(Array.from({ length: 40 }, () => 2));
            const data: DataNodeLike = {
                name: "top", count: 1000, selfCount: 0, children: [
                    { name: "large", count: 920, selfCount: 920 },
                    { ...genus, name: "genus" }
                ]
            };
            const levels: Record<string, number> = { top: 0, large: 1, genus: 1 };
            for (let i = 0; i < 40; i++) {
                levels[`c${i}`] = 2;
            }
            const { root, layout } = layoutFor(data, levels, { enableGrouping: true, groupMaxChildren: 6 });

            const genusNode = root.children.find(c => c.name === "genus")!;
            const zoomed = layout.compute(genusNode, 0, 0.05);
            const named = zoomed.cells.filter(c => c.kind === "node" && c.startLevel === 2);
            expect(named).toHaveLength(6);
            named.forEach(c => expect(c.to - c.from).toBeGreaterThanOrEqual(0.05 - 1e-9));

            const other = zoomed.cells.find(c => c.kind === "other")!;
            const expanded = layout.compute(other.node, 0, 0.05);
            const members = expanded.cells.filter(c => c.kind === "node");
            expect(members.length).toBeGreaterThan(0);
            members.forEach(c => expect(c.to - c.from).toBeGreaterThanOrEqual(0.05 - 1e-9));
            const nested = expanded.cells.filter(c => c.kind === "other" && c.node !== expanded.root);
            nested.forEach(c => expect(c.to).toBeCloseTo(1));
        });
    });

    it("should merge the children after the maximum number of children", () => {
        const data: DataNodeLike = {
            name: "root", count: 10, selfCount: 0, children: ["a", "b", "c", "d"].map(name => (
                { name, count: 2.5, selfCount: 2.5 }
            ))
        };
        const { root, layout } = layoutFor(data, { root: 0, a: 1, b: 1, c: 1, d: 1 }, {
            enableGrouping: true,
            groupMaxChildren: 2,
            compare: (a: DataNode, b: DataNode) => a.name.localeCompare(b.name)
        });
        const view = layout.compute(root);

        expect(view.cells.map(c => c.node.name)).toEqual(["root", "a", "b", "other"]);
    });

    it("should keep a cell below the minimum extent but lay out nothing below it", () => {
        const data: DataNodeLike = {
            name: "root", count: 100, selfCount: 0, children: [
                { name: "big", count: 90, selfCount: 90 },
                { name: "small", count: 10, selfCount: 0, children: [{ name: "s1", count: 10, selfCount: 10 }] }
            ]
        };
        const { root, layout } = layoutFor(data, { root: 0, big: 1, small: 1, s1: 2 });
        const view = layout.compute(root, 0.2);

        expect(view.cells.map(c => c.node.name).sort()).toEqual(["big", "root", "small"]);
    });

    it("should lay out the subtree of a node that becomes the root", () => {
        const { root, layout } = layoutFor(tree, depths);
        const b = root.children.find(c => c.name === "b")!;
        const view = layout.compute(b);

        expect(view.root).toBe(b);
        expect(view.levels).toEqual([1, 2]);
        expect(cellNamed(view.cells, "b")).toMatchObject({ from: 0, to: 1 });
        expect(cellNamed(view.cells, "b1").to).toBeCloseTo(0.75);
    });
});
