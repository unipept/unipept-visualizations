import { describe, it, expect } from "vitest";
import DataNode, { DataNodeLike } from "./../../../DataNode";
import IciclePreprocessor from "./../IciclePreprocessor";
import IcicleLayout, { IcicleCell, IcicleLayoutOptions, IcicleView } from "./../IcicleLayout";
import taxonomyObject from "../../../test/resources/taxonomy.json";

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
        ...options
    });
    return { root, layout };
}

/**
 * A tree of leaves under one root, named c0, c1, ... with the given counts, and their levels.
 */
function flat(counts: number[]): { data: DataNodeLike, levels: Record<string, number> } {
    const levels: Record<string, number> = { root: 0 };
    const children = counts.map((count, i) => {
        levels[`c${i}`] = 1;
        return { name: `c${i}`, count, selfCount: count };
    });
    return { data: { name: "root", count: counts.reduce((a, b) => a + b, 0), selfCount: 0, children }, levels };
}

function cellNamed(cells: IcicleCell[], name: string): IcicleCell {
    const cell = cells.find(c => c.node.name === name && c.kind !== "bridge");
    expect(cell).toBeDefined();
    return cell!;
}

const extentOf = (cell: IcicleCell) => cell.to - cell.from;
const childrenOfRoot = (view: IcicleView) => view.cells.filter(c => c.startLevel === 1 && c.kind !== "bridge");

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
    describe("placing cells", () => {
        it("should divide the extent of a node over its children in sort order, leaving the self count out", () => {
            const { root, layout } = layoutFor(tree, depths);
            const view = layout.compute(root);

            expect(view.levels).toEqual([0, 1, 2]);
            expect(cellNamed(view.cells, "root")).toMatchObject({ from: 0, to: 1, startLevel: 0, endLevel: 0 });
            expect(cellNamed(view.cells, "b").to).toBeCloseTo(60 / 90);
            expect(cellNamed(view.cells, "a").from).toBeCloseTo(60 / 90);
            expect(cellNamed(view.cells, "a").to).toBeCloseTo(1);
            expect(cellNamed(view.cells, "b1").to).toBeCloseTo(0.5);
            expect(cellNamed(view.cells, "b1").parent).toBe(cellNamed(view.cells, "b"));
        });

        it("should follow a custom sort order", () => {
            const { root, layout } = layoutFor(tree, depths, {
                compare: (a: DataNode, b: DataNode) => a.name.localeCompare(b.name)
            });
            const view = layout.compute(root);

            expect(cellNamed(view.cells, "a").from).toBeCloseTo(0);
            expect(cellNamed(view.cells, "b").from).toBeCloseTo(30 / 90);
        });

        it("should let a cell cover skipped levels and bridge to a child that starts later than its siblings", () => {
            const data: DataNodeLike = {
                name: "root", count: 10, selfCount: 0, children: [
                    { name: "x", count: 6, selfCount: 6 },
                    { name: "y", count: 4, selfCount: 0, children: [{ name: "y1", count: 4, selfCount: 4 }] }
                ]
            };
            const { root, layout } = layoutFor(data, { root: 0, x: 1, y: 3, y1: 5 }, { hideEmptyLevels: false });
            const view = layout.compute(root);

            expect(cellNamed(view.cells, "root").endLevel).toEqual(0);
            expect(cellNamed(view.cells, "y")).toMatchObject({ startLevel: 3, endLevel: 4 });
            const bridge = view.cells.find(c => c.key === `${cellNamed(view.cells, "y").key}/bridge`)!;
            expect(bridge).toMatchObject({ kind: "bridge", startLevel: 1, endLevel: 2, node: root });
            expect(bridge.from).toBeCloseTo(0.6);
        });

        it("should hide levels at which no cell starts", () => {
            const { root, layout } = layoutFor(tree, { root: 0, a: 2, b: 2, b1: 5, b2: 5 });
            const view = layout.compute(root);

            expect(view.levels).toEqual([0, 2, 5]);
            expect(cellNamed(view.cells, "b").endLevel).toEqual(4);
        });

        it("should place the children of a node without a level in its extent", () => {
            const { root, layout } = layoutFor(tree, { a: 1, b: 1, b1: 2, b2: 2 });
            const view = layout.compute(root);

            expect(view.cells.map(c => c.node.name)).not.toContain("root");
            expect(view.levels).toEqual([1, 2]);
            expect(cellNamed(view.cells, "b").parent).toBeNull();
        });

        it("should keep a cell below the minimum extent but place nothing below it", () => {
            const data: DataNodeLike = {
                name: "root", count: 100, selfCount: 0, children: [
                    { name: "big", count: 90, selfCount: 90 },
                    { name: "small", count: 10, selfCount: 0, children: [{ name: "s1", count: 10, selfCount: 10 }] }
                ]
            };
            const { root, layout } = layoutFor(data, { root: 0, big: 1, small: 1, s1: 2 });

            expect(layout.compute(root, 0.2).cells.map(c => c.node.name).sort()).toEqual(["big", "root", "small"]);
        });

        it("should lay out the subtree of a node that becomes the root", () => {
            const { root, layout } = layoutFor(tree, depths);
            const view = layout.compute(root.children.find(c => c.name === "b")!);

            expect(view.levels).toEqual([1, 2]);
            expect(cellNamed(view.cells, "b")).toMatchObject({ from: 0, to: 1 });
            expect(cellNamed(view.cells, "b1").to).toBeCloseTo(0.75);
        });
    });

    describe("grouping", () => {
        const grouping = { enableGrouping: true };
        const groupOf = (view: IcicleView) => view.cells.find(c => c.kind === "other" && c.node !== view.root);

        it("should group children below the minimum share after the others, up to the last level", () => {
            const { data, levels } = flat([50, 40, 5, 3, 2]);
            const { root, layout } = layoutFor(data, levels, { ...grouping, groupMinShare: 0.06 });
            const view = layout.compute(root);

            expect(childrenOfRoot(view).map(c => c.node.name)).toEqual(["c0", "c1", "other"]);
            const other = groupOf(view)!;
            expect(other.node.count).toEqual(10);
            expect(layout.groupOf(other.node)!.members.map(n => n.name)).toEqual(["c2", "c3", "c4"]);
            expect(other.from).toBeCloseTo(0.9);
            expect(other.to).toBeCloseTo(1);
        });

        it("should group the children after the maximum number, and apply both rules together", () => {
            const { data, levels } = flat([30, 30, 30, 5, 5]);
            const max = layoutFor(data, levels, { ...grouping, groupMaxChildren: 2 });
            expect(childrenOfRoot(max.layout.compute(max.root)).map(c => c.node.name)).toEqual(["c0", "c1", "other"]);

            const both = layoutFor(data, levels, { ...grouping, groupMinShare: 0.1, groupMaxChildren: 4 });
            const group = groupOf(both.layout.compute(both.root))!;
            expect(both.layout.groupOf(group.node)!.members.map(n => n.name)).toEqual(["c3", "c4"]);
        });

        it("should form no group of one node and no group of every node", () => {
            const one = flat([60, 39, 1]);
            const single = layoutFor(one.data, one.levels, { ...grouping, groupMinShare: 0.05 });
            expect(groupOf(single.layout.compute(single.root))).toBeUndefined();

            const every = flat([4, 3, 3, 2, 1]);
            const capped = layoutFor(every.data, every.levels, { ...grouping, groupMinShare: 0.5, groupMaxChildren: 2 });
            const cappedNames = childrenOfRoot(capped.layout.compute(capped.root)).map(c => c.node.name);
            expect(cappedNames).toEqual(["c0", "c1", "other"]);
            const uncapped = layoutFor(every.data, every.levels, { ...grouping, groupMinShare: 0.5 });
            expect(groupOf(uncapped.layout.compute(uncapped.root))).toBeUndefined();
        });

        it("should line a group up with its siblings when the grouped nodes start later", () => {
            const data: DataNodeLike = {
                name: "root", count: 100, selfCount: 0, children: [
                    { name: "x", count: 90, selfCount: 0, children: [{ name: "x1", count: 90, selfCount: 90 }] },
                    { name: "y", count: 6, selfCount: 6 },
                    { name: "z", count: 4, selfCount: 4 }
                ]
            };
            const { root, layout } = layoutFor(data, { root: 0, x: 1, x1: 2, y: 3, z: 3 }, {
                ...grouping,
                groupMinShare: 0.1,
                hideEmptyLevels: false
            });

            expect(groupOf(layout.compute(root))).toMatchObject({ startLevel: 1, endLevel: 2 });
        });

        it("should group children too small to draw, but never the first one", () => {
            const { data, levels } = flat([98, 1, 1]);
            const { root, layout } = layoutFor(data, levels, grouping);
            expect(childrenOfRoot(layout.compute(root, 0.015)).map(c => c.node.name)).toEqual(["c0", "other"]);

            const tiny = flat([1, 1, 1]);
            const all = layoutFor(tiny.data, tiny.levels, grouping);
            expect(childrenOfRoot(all.layout.compute(all.root, 0.5)).map(c => c.node.name)).toEqual(["c0", "other"]);
        });

        it("should place a group directly after the last named child, in every view", () => {
            const root = new IciclePreprocessor().preprocessData(taxonomyObject);
            const depth = new Map<DataNode, number>();
            const walk = (node: DataNode, d: number) => {
                depth.set(node, d);
                node.children.forEach(c => walk(c, d + 1));
            };
            walk(root, 0);
            const layout = new IcicleLayout({
                levelOf: (node: DataNode) => depth.get(node) ?? null,
                compare: (a: DataNode, b: DataNode) => b.count - a.count,
                enableGrouping: true,
                groupMinShare: 0,
                groupMaxChildren: 3,
                otherLabel: "other",
                maxLevels: undefined,
                hideEmptyLevels: true
            });

            const check = (view: IcicleView) => {
                const others = view.cells.filter(c => c.kind === "other" && c.node !== view.root);
                for (const other of others) {
                    const siblings = view.cells.filter(c => c.kind === "node" && c.parent === other.parent);
                    const last = siblings.reduce((max, c) => Math.max(max, c.to), other.parent?.from ?? 0);
                    expect(other.from).toBeCloseTo(last, 9);
                }
                return others;
            };

            const others = check(layout.compute(root, 0.005));
            expect(others.length).toBeGreaterThan(0);
            check(layout.compute(root.children.find(c => c.name === "Bacteria")!, 0.005));
            for (const other of others) {
                check(layout.compute(other.node, 0.005));
            }
        });

        it("should lay out a group as a root, and show more of it on every expansion", () => {
            const { data, levels } = flat(Array.from({ length: 40 }, () => 1));
            const { root, layout } = layoutFor(data, levels, { ...grouping, groupMinShare: 0.05, groupMaxChildren: 6 });

            const first = groupOf(layout.compute(root))!;
            let other: IcicleCell | undefined = first;
            let steps = 0;
            while (other) {
                const view = layout.compute(other.node);
                expect(view.cells.filter(c => c.kind === "node").length).toBeGreaterThan(0);
                other = groupOf(view);
                steps++;
            }
            expect(steps).toEqual(6);

            const expanded = layout.compute(first.node);
            expect(expanded.rootKey).toEqual(first.key);
            expect(cellNamed(expanded.cells, "other")).toMatchObject({ startLevel: 0, from: 0, to: 1 });
            expect(layout.groupOf(first.node)!.parent).toBe(root);
        });
    });

    describe("with a minimum node extent", () => {
        it("should keep every child to scale when the named children are large enough, or without grouping", () => {
            const large = flat([50, 30, 20]);
            const a = layoutFor(large.data, large.levels, { enableGrouping: true });
            expect(childrenOfRoot(a.layout.compute(a.root, 0, 0.1)).map(extentOf))
                .toEqual([0.5, 0.3, 0.2].map(x => expect.closeTo(x, 9)));

            const small = flat([50, 30, 10, 5, 5]);
            const b = layoutFor(small.data, small.levels);
            expect(childrenOfRoot(b.layout.compute(b.root, 0, 0.08)).map(extentOf))
                .toEqual([0.5, 0.3, 0.1, 0.05, 0.05].map(x => expect.closeTo(x, 9)));
        });

        it("should take the room from the group, which keeps the minimum, and never from larger children", () => {
            const { data, levels } = flat([60, 20, 5, 5, 5, 5]);
            const { root, layout } = layoutFor(data, levels, { enableGrouping: true, groupMaxChildren: 3 });
            const cells = childrenOfRoot(layout.compute(root, 0, 0.1));

            expect(cells.map(c => c.node.name)).toEqual(["c0", "c1", "c2", "other"]);
            expect(cells.map(extentOf)).toEqual([0.6, 0.2, 0.1, 0.1].map(x => expect.closeTo(x, 9)));
            expect(cells[2].scale).toBeCloseTo(2);
            expect(cells[3].scale).toBeCloseTo(0.1 / 0.15);
            expect(cells[3].node.count).toEqual(15);
        });

        it("should give the minimum to fewer children, largest first, and group the rest", () => {
            const { data, levels } = flat([10, 9, 8, 7, 6, 5, 4, 3, 2, 1]);
            const { root, layout } = layoutFor(data, levels, { enableGrouping: true });
            const cells = childrenOfRoot(layout.compute(root, 0, 0.25));

            expect(cells.map(c => c.node.name)).toEqual(["c0", "c1", "c2", "other"]);
            cells.forEach(c => expect(extentOf(c)).toBeGreaterThanOrEqual(0.25 - 1e-9));
            expect(cells[3].to).toBeCloseTo(1);
        });

        it("should lay out the subtree of an enlarged child within its extent", () => {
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
            const levels = { root: 0, big: 1, small: 1, g1: 1, g2: 1, g3: 1, s1: 2, s2: 2 };
            const { root, layout } = layoutFor(data, levels, {
                enableGrouping: true,
                groupMaxChildren: 2,
                compare: (a: DataNode, b: DataNode) => b.count - a.count || (a.name === "small" ? -1 : 1)
            });
            const view = layout.compute(root, 0, 0.1);

            const small = cellNamed(view.cells, "small");
            expect(extentOf(small)).toBeCloseTo(0.1);
            expect(cellNamed(view.cells, "s1").from).toBeCloseTo(small.from);
            expect(extentOf(cellNamed(view.cells, "s1"))).toBeCloseTo(0.08);
            expect(cellNamed(view.cells, "s2").to).toBeCloseTo(small.to);
        });

        it("should apply the minimum again after a zoom and inside an expanded group", () => {
            const genus = flat(Array.from({ length: 40 }, () => 2));
            const data: DataNodeLike = {
                name: "top", count: 1000, selfCount: 0, children: [
                    { name: "large", count: 920, selfCount: 920 },
                    { ...genus.data, name: "genus" }
                ]
            };
            const levels: Record<string, number> = { top: 0, large: 1, genus: 1 };
            Object.keys(genus.levels).filter(n => n !== "root").forEach(n => levels[n] = 2);
            const { root, layout } = layoutFor(data, levels, { enableGrouping: true, groupMaxChildren: 6 });

            const zoomed = layout.compute(root.children.find(c => c.name === "genus")!, 0, 0.05);
            const named = zoomed.cells.filter(c => c.kind === "node" && c.startLevel === 2);
            expect(named).toHaveLength(6);
            named.forEach(c => expect(extentOf(c)).toBeGreaterThanOrEqual(0.05 - 1e-9));

            const expanded = layout.compute(zoomed.cells.find(c => c.kind === "other")!.node, 0, 0.05);
            expanded.cells.filter(c => c.kind === "node")
                .forEach(c => expect(extentOf(c)).toBeGreaterThanOrEqual(0.05 - 1e-9));
        });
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

        it("should end at the last level and mark the nodes with hidden levels, never a leaf or a group", () => {
            const { root, layout } = layoutFor(deep, deepLevels, { hideEmptyLevels: false });
            expect(layout.compute(root).cells.some(c => c.hiddenLevels)).toBe(false);

            const view = layout.compute(root, 0, 0, 1);
            expect(view.levels).toEqual([0, 1]);
            expect(view.cells.map(c => c.node.name).sort()).toEqual(["a", "b", "c", "root"]);
            expect(view.cells.filter(c => c.hiddenLevels).map(c => c.node.name).sort()).toEqual(["a", "c"]);

            const grouped = layoutFor(deep, deepLevels, {
                hideEmptyLevels: false,
                enableGrouping: true,
                groupMaxChildren: 1
            });
            const groupedView = grouped.layout.compute(grouped.root, 0, 0, 1);
            expect(groupedView.cells.find(c => c.kind === "other")!.hiddenLevels).toBe(false);
        });

        it("should clip a cell that covers skipped levels at the last level", () => {
            const { root, layout } = layoutFor(deep, deepLevels, { hideEmptyLevels: false });
            const view = layout.compute(root, 0, 0, 2);

            expect(cellNamed(view.cells, "c")).toMatchObject({ startLevel: 1, endLevel: 2, hiddenLevels: true });
        });

        it("should move the window with the root and apply together with the maximum number of levels", () => {
            const { root, layout } = layoutFor(deep, deepLevels, { hideEmptyLevels: false });
            const a = root.children.find(c => c.name === "a")!;
            expect(layout.compute(a, 0, 0, 2).levels).toEqual([1, 2]);
            expect(layout.compute(a).levels).toEqual([1, 2, 3]);

            const limited = layoutFor(deep, deepLevels, { hideEmptyLevels: false, maxLevels: 2 });
            expect(limited.layout.compute(limited.root, 0, 0, 2).levels).toEqual([0, 1]);
        });
    });

    describe("filling the view", () => {
        // A tree with nodes of every size: a few large children and many small ones at every level.
        const generated = (): DataNodeLike => {
            let seed = 7;
            const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
            const grow = (name: string, depth: number): DataNodeLike => {
                if (depth === 5) {
                    const count = 1 + Math.floor(random() * 20);
                    return { name, count, selfCount: count };
                }
                const width = 1 + Math.floor(random() * (depth === 0 ? 6 : 25));
                const children = Array.from({ length: width }, (_v, i) => grow(`${name}.${i}`, depth + 1));
                const self = Math.floor(random() * 5);
                return { name, count: children.reduce((total, c) => total + c.count, 0) + self, selfCount: self, children };
            };
            return grow("g", 0);
        };

        const settings = [
            { enableGrouping: true, minExtent: 2 / 500, minNodeExtent: 0 },
            { enableGrouping: true, minExtent: 2 / 500, minNodeExtent: 18 / 500 },
            { enableGrouping: false, minExtent: 2 / 500, minNodeExtent: 0 },
            { enableGrouping: false, minExtent: 0, minNodeExtent: 18 / 500 }
        ];

        for (const [name, data] of Object.entries({ taxonomy: taxonomyObject as DataNodeLike, generated: generated() })) {
            it(`should fill the extent of the root with its children in every view of the ${name} tree`, () => {
                const root = new IciclePreprocessor().preprocessData(data);
                const depth = new Map<DataNode, number>();
                const walk = (node: DataNode, d: number) => {
                    depth.set(node, d);
                    node.children.forEach(c => walk(c, d + 1));
                };
                walk(root, 0);

                const views = [root, ...root.children.filter(c => c.children.length > 0)];
                for (let deepest = root; deepest.children.some(c => c.children.length > 0);) {
                    deepest = deepest.children.filter(c => c.children.length > 0).sort((x, y) => y.count - x.count)[0];
                    views.push(deepest);
                }

                for (const option of settings) {
                    const layout = new IcicleLayout({
                        levelOf: (node: DataNode) => depth.get(node) ?? null,
                        compare: (a: DataNode, b: DataNode) => b.count - a.count,
                        enableGrouping: option.enableGrouping,
                        groupMinShare: 0.02,
                        groupMaxChildren: 6,
                        otherLabel: "other",
                        maxLevels: undefined,
                        hideEmptyLevels: true
                    });
                    for (const node of views) {
                        const view = layout.compute(node, option.minExtent, option.minNodeExtent);
                        const rootCell = view.cells.find(c => c.node === view.root) ?? null;
                        const children = view.cells
                            .filter(c => c.parent === rootCell && c !== rootCell && c.kind !== "bridge")
                            .sort((x, y) => x.from - y.from);
                        let position = 0;
                        for (const child of children) {
                            expect(child.from, `${node.name} ${JSON.stringify(option)}`).toBeCloseTo(position, 9);
                            position = child.to;
                        }
                        expect(position).toBeCloseTo(1, 9);
                    }
                }
            });
        }
    });
});
