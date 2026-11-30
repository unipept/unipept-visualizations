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

        it("should let a cell cover skipped levels and put a child that starts later in a unit", () => {
            const data: DataNodeLike = {
                name: "root", count: 10, selfCount: 0, children: [
                    { name: "x", count: 6, selfCount: 6 },
                    { name: "y", count: 4, selfCount: 0, children: [{ name: "y1", count: 4, selfCount: 4 }] }
                ]
            };
            const { root, layout } = layoutFor(data, { root: 0, x: 1, y: 3, y1: 5 }, { hideEmptyLevels: false });
            const view = layout.compute(root);

            expect(cellNamed(view.cells, "root").endLevel).toEqual(0);
            const y = cellNamed(view.cells, "y");
            expect(y).toMatchObject({ startLevel: 3, endLevel: 4 });
            // The unit of y covers the skipped levels as one bridge, and y hangs below it.
            const bridge = y.parent!;
            expect(bridge).toMatchObject({ kind: "bridge", startLevel: 1, endLevel: 2 });
            expect(bridge.from).toBeCloseTo(0.6);
            expect(bridge.to).toBeCloseTo(1);
            expect(bridge.parent).toBe(cellNamed(view.cells, "root"));
            expect(layout.unitOf(bridge.node)!.members).toEqual([root.children[1]]);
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

    it("should give nodes with the same id cells of their own", () => {
        const data: DataNodeLike = {
            id: 1, name: "root", count: 10, selfCount: 0, children: [
                { id: 7, name: "x", count: 6, selfCount: 6 },
                { id: 7, name: "y", count: 4, selfCount: 4 }
            ]
        };
        const { root, layout } = layoutFor(data, { root: 0, x: 1, y: 1 });
        const view = layout.compute(root);

        const x = cellNamed(view.cells, "x");
        const y = cellNamed(view.cells, "y");
        expect(x.key).not.toEqual(y.key);
        expect(new Set(view.cells.map(c => c.key)).size).toEqual(view.cells.length);
    });

    it("should keep the ids as given and give missing ids ones that collide with none", () => {
        const root = new IciclePreprocessor().preprocessData({
            name: "root", count: 3, selfCount: 0, children: [
                { id: 0, name: "zero", count: 1, selfCount: 1 },
                { id: 1, name: "one", count: 1, selfCount: 1 },
                { name: "none", count: 1, selfCount: 1 }
            ]
        });

        expect(root.children.map(c => c.id).slice(0, 2)).toEqual([0, 1]);
        const ids = [root.id, ...root.children.map(c => c.id)];
        expect(new Set(ids).size).toEqual(4);
        expect(ids.filter(id => id > 1)).toHaveLength(2);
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
            const capped = layoutFor(every.data, every.levels, {
                ...grouping,
                groupMinShare: 0.5,
                groupMaxChildren: 2
            });
            const cappedNames = childrenOfRoot(capped.layout.compute(capped.root)).map(c => c.node.name);
            expect(cappedNames).toEqual(["c0", "c1", "other"]);
            const uncapped = layoutFor(every.data, every.levels, { ...grouping, groupMinShare: 0.5 });
            expect(groupOf(uncapped.layout.compute(uncapped.root))).toBeUndefined();
        });

        it("should line a group up with its siblings, and group a unit as one child", () => {
            const data: DataNodeLike = {
                name: "root", count: 100, selfCount: 0, children: [
                    { name: "x", count: 90, selfCount: 0, children: [{ name: "x1", count: 90, selfCount: 90 }] },
                    { name: "w", count: 5, selfCount: 5 },
                    { name: "y", count: 3, selfCount: 3 },
                    { name: "z", count: 2, selfCount: 2 }
                ]
            };
            const { root, layout } = layoutFor(data, { root: 0, x: 1, x1: 2, w: 1, y: 3, z: 3 }, {
                ...grouping,
                groupMinShare: 0.06,
                hideEmptyLevels: false
            });
            const view = layout.compute(root);

            // y and z skip level 2 and form one unit of 5, which is grouped with w as one child.
            const other = groupOf(view)!;
            expect(other).toMatchObject({ startLevel: 1, endLevel: 2 });
            const members = layout.groupOf(other.node)!.members;
            expect(members.map(n => n.name)).toEqual(["w", ""]);
            expect(layout.unitOf(members[1])!.members.map(n => n.name)).toEqual(["y", "z"]);

            // Expanding the group shows the unit again: one bridge with y and z below it.
            const expanded = layout.compute(other.node);
            const bridge = expanded.cells.find(c => c.kind === "bridge")!;
            expect(expanded.cells.filter(c => c.parent === bridge).map(c => c.node.name)).toEqual(["y", "z"]);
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

            // The root cell is the parent of the group, at its own level, over the whole extent; below it, only the
            // members of the group.
            const expanded = layout.compute(first.node);
            const rootCell = expanded.cells.find(c => c.key === expanded.rootKey)!;
            expect(rootCell).toMatchObject({ node: root, part: first.node, kind: "node", startLevel: 0 });
            expect(rootCell).toMatchObject({ from: 0, to: 1 });
            expect(rootCell.key).toEqual(layout.compute(root).rootKey);
            const members = new Set(layout.groupOf(first.node)!.members);
            const below = expanded.cells.filter(c => c.parent === rootCell);
            expect(below.filter(c => c.kind === "node").every(c => members.has(c.node))).toBe(true);
            expect(below[below.length - 1].to).toBeCloseTo(1);
            expect(layout.groupOf(first.node)!.parent).toBe(root);
        });

        it("should keep a group as its own root cell when its parent has no level", () => {
            const { data, levels } = flat([50, 30, 10, 5, 5]);
            const { root, layout } = layoutFor(data, { ...levels, root: undefined as unknown as number }, {
                ...grouping,
                groupMaxChildren: 2
            });
            const group = groupOf(layout.compute(root))!;
            const expanded = layout.compute(group.node);

            expect(expanded.rootKey).toEqual(group.key);
            expect(cellNamed(expanded.cells, "other")).toMatchObject({ part: null, startLevel: 0, from: 0, to: 1 });
            expect(expanded.cells.filter(c => c.kind === "node").map(c => c.node.name)).toEqual(["c2", "c3", "c4"]);
        });
    });

    describe("looking through nodes without a level", () => {
        // Like the superorders under a class: E and L get no cell, so P, S and C are the visible children of M.
        const lineage: DataNodeLike = {
            name: "root", count: 20, selfCount: 0, children: [
                { name: "M", count: 20, selfCount: 1, children: [
                    { name: "E", count: 13, selfCount: 1, children: [
                        { name: "P", count: 11, selfCount: 11 },
                        { name: "S", count: 1, selfCount: 1 }
                    ] },
                    { name: "L", count: 6, selfCount: 0, children: [
                        { name: "C", count: 2, selfCount: 2 },
                        { name: "G", count: 4, selfCount: 4 }
                    ] }
                ] }
            ]
        };
        // G skips level 2.
        const lineageLevels = { root: 0, M: 1, P: 2, S: 2, C: 2, G: 3 };

        /**
         * Under every cell, the named children are sorted by count and the group, if any, comes last.
         */
        const expectSortedPerVisibleParent = (view: IcicleView) => {
            // Under every cell (and under a unit), the named children and units are sorted by count and "other" comes
            // last; a unit counts with the total of its members.
            const parents = new Set(view.cells.map(c => c.parent));
            for (const parent of parents) {
                const children = view.cells
                    .filter(c => c.parent === parent && c.node !== view.root)
                    .sort((a, b) => a.from - b.from);
                const named = children.filter(c => c.kind !== "other");
                expect(children.filter(c => c.kind === "bridge").length).toBeLessThanOrEqual(1);
                named.slice(1).forEach((c, i) => expect(c.node.count).toBeLessThanOrEqual(named[i].node.count));
                const others = children.filter(c => c.kind === "other");
                expect(others.length).toBeLessThanOrEqual(1);
                if (others.length === 1) {
                    expect(children[children.length - 1]).toBe(others[0]);
                }
            }
        };

        it("should sort the visible children of a cell as one list", () => {
            const { root, layout } = layoutFor(lineage, lineageLevels, { hideEmptyLevels: false });
            const view = layout.compute(root);

            // G skips a level and forms a unit of 4, sorted between P and C.
            const under = view.cells.filter(c => c.parent === cellNamed(view.cells, "M"));
            expect(under.map(c => c.kind === "bridge" ? "unit" : c.node.name)).toEqual(["P", "unit", "C", "S"]);
            expectSortedPerVisibleParent(view);
            // The visible children fill M; the counts that E holds itself belong to no visible child.
            expect(under[under.length - 1].to).toBeCloseTo(cellNamed(view.cells, "M").to);
        });

        it("should group the visible children of a cell into one group that comes last", () => {
            const { root, layout } = layoutFor(lineage, lineageLevels, {
                hideEmptyLevels: false,
                enableGrouping: true,
                groupMaxChildren: 2
            });
            const view = layout.compute(root);

            const under = view.cells.filter(c => c.parent === cellNamed(view.cells, "M"));
            expect(under.map(c => c.kind === "bridge" ? "unit" : c.node.name)).toEqual(["P", "unit", "other"]);
            const group = layout.groupOf(under[2].node)!;
            expect(group.members.map(n => n.name)).toEqual(["C", "S"]);
            expect(group.parent.name).toEqual("M");
            expectSortedPerVisibleParent(view);

            // Expanding the group shows those visible children, sorted, below M.
            const expanded = layout.compute(under[2].node);
            expect(expanded.cells.filter(c => c.kind === "node").map(c => c.node.name)).toEqual(["M", "C", "S"]);
            expect(cellNamed(expanded.cells, "C").parent).toBe(cellNamed(expanded.cells, "M"));
            expectSortedPerVisibleParent(expanded);
        });

        it("should bridge only real skipped levels, and show the visible children of a root without a level", () => {
            const { root, layout } = layoutFor(lineage, lineageLevels, { hideEmptyLevels: false });
            const view = layout.compute(root);

            // G starts at level 3 below M (level 1): level 2 is skipped for G and bridged; E and L are not levels.
            const bridges = view.cells.filter(c => c.kind === "bridge");
            expect(bridges).toHaveLength(1);
            expect(bridges[0]).toMatchObject({ startLevel: 2, endLevel: 2, parent: cellNamed(view.cells, "M") });
            expect(cellNamed(view.cells, "M").endLevel).toEqual(1);

            const e = root.children[0].children.find(c => c.name === "E")!;
            const zoomed = layout.compute(e);
            expect(zoomed.rootKey).toEqual("");
            expect(zoomed.cells.map(c => c.node.name)).toEqual(["P", "S"]);
            expect(zoomed.cells[1].to).toBeCloseTo(1);
        });

        it("should keep the visible children of every cell of the taxonomy sorted, with the group last", () => {
            const root = new IciclePreprocessor().preprocessData(taxonomyObject);
            const ranks = ["superkingdom", "kingdom", "phylum", "class", "order", "family", "genus", "species"];
            const level = (node: DataNode) => {
                const index = ranks.indexOf(node.extra?.rank);
                return index < 0 ? null : index;
            };
            for (const [minShare, maxChildren, minNode] of [[0.01, Infinity, 0], [0, 6, 0], [0.05, 6, 22 / 500]]) {
                const layout = new IcicleLayout({
                    levelOf: level,
                    compare: (a: DataNode, b: DataNode) => b.count - a.count,
                    enableGrouping: true,
                    groupMinShare: minShare,
                    groupMaxChildren: maxChildren,
                    otherLabel: "other",
                    maxLevels: undefined,
                    hideEmptyLevels: true
                });
                const view = layout.compute(root, 2 / 500, minNode);
                expectSortedPerVisibleParent(view);
                for (const cell of view.cells.filter(c => c.node !== root && c.kind !== "bridge")) {
                    expectSortedPerVisibleParent(layout.compute(cell.node, 2 / 500, minNode));
                }
            }
        });
    });

    describe("units of children that skip a level", () => {
        const levels = { root: 0, a: 1, b: 2, c: 3, d: 2, e: 2, f: 2, g: 2 };

        it("should sort a unit among its siblings by the total of its members, and its members inside it", () => {
            const data: DataNodeLike = {
                name: "root", count: 13, selfCount: 0, children: [
                    { name: "a", count: 5, selfCount: 5 },
                    { name: "d", count: 2, selfCount: 2 },
                    { name: "e", count: 4, selfCount: 4 },
                    { name: "f", count: 1, selfCount: 1 },
                    { name: "g", count: 1, selfCount: 1 }
                ]
            };
            // d, e, f and g skip level 1: one unit of 8, before a.
            const { root, layout } = layoutFor(data, { ...levels, root: 0 }, { hideEmptyLevels: false });
            const view = layout.compute(root);

            const bridge = view.cells.find(c => c.kind === "bridge")!;
            expect(bridge).toMatchObject({ startLevel: 1, endLevel: 1, from: 0 });
            expect(bridge.to).toBeCloseTo(8 / 13);
            const members = view.cells.filter(c => c.parent === bridge).map(c => c.node.name);
            expect(members).toEqual(["e", "d", "f", "g"]);

            // A custom comparator compares the unit as a node without a name, with the total as its count.
            const byName = layoutFor(data, levels, {
                hideEmptyLevels: false,
                compare: (x: DataNode, y: DataNode) => x.name.localeCompare(y.name)
            });
            const named = byName.layout.compute(byName.root);
            expect(named.cells.find(c => c.kind === "bridge")!.from).toEqual(0);
        });

        it("should count a unit as one child for grouping, and group its members inside it", () => {
            const data: DataNodeLike = {
                name: "root", count: 100, selfCount: 0, children: [
                    { name: "a", count: 50, selfCount: 50 },
                    { name: "d", count: 20, selfCount: 20 },
                    { name: "e", count: 15, selfCount: 15 },
                    { name: "f", count: 10, selfCount: 10 },
                    { name: "g", count: 5, selfCount: 5 }
                ]
            };
            const custom = { ...levels, a: 1, d: 2, e: 2, f: 2, g: 2 };
            const { root, layout } = layoutFor(data, custom, { enableGrouping: true, groupMaxChildren: 2 });
            const view = layout.compute(root);

            // The unit of 50 is one child: with a, two children, so nothing of the root is grouped.
            expect(view.cells.filter(c => c.kind === "other" && c.parent?.node === root)).toHaveLength(0);
            // Inside the unit, two members keep a cell and the rest go into the unit's own "other", last.
            const bridge = view.cells.find(c => c.kind === "bridge")!;
            const inside = view.cells.filter(c => c.parent === bridge).sort((x, y) => x.from - y.from);
            expect(inside.map(c => c.node.name)).toEqual(["d", "e", "other"]);
            expect(inside[2]).toMatchObject({ startLevel: 2 });
            expect(inside[2].to).toBeCloseTo(bridge.to);
            const group = layout.groupOf(inside[2].node)!;
            expect(group.members.map(n => n.name)).toEqual(["f", "g"]);
            expect(layout.dataParentOf(inside[2].node)).toBe(root);
        });

        describe("expanding a group inside a unit", () => {
            const data: DataNodeLike = {
                name: "root", count: 100, selfCount: 0, children: [
                    { name: "a", count: 50, selfCount: 50 },
                    ...Object.entries({ d: 20, e: 15, f: 10, g: 3, h: 1, i: 1 })
                        .map(([name, count]) => ({ name, count, selfCount: count }))
                ]
            };
            const custom = { root: 0, a: 1, d: 2, e: 2, f: 2, g: 2, h: 2, i: 2 };
            const setup = () => {
                const { root, layout } = layoutFor(data, custom, { enableGrouping: true, groupMaxChildren: 2 });
                const view = layout.compute(root);
                const group = view.cells.find(c => c.kind === "other")!;
                return { root, layout, view, group };
            };

            it("should show the members below the parent at its own level, joined by the bridge of the unit", () => {
                const { root, layout, view, group } = setup();
                expect(layout.groupOf(group.node)!.members.map(n => n.name)).toEqual(["f", "g", "h", "i"]);

                const expanded = layout.compute(group.node);
                expect(expanded.levels).toEqual([0, 1, 2]);
                const rootCell = expanded.cells.find(c => c.key === expanded.rootKey)!;
                expect(rootCell).toMatchObject({ node: root, part: group.node, startLevel: 0, endLevel: 0 });
                expect(rootCell).toMatchObject({ from: 0, to: 1 });
                expect(rootCell.key).toEqual(view.rootKey);

                // The bridge spans the skipped level and keeps its key, so that it stays the same element.
                const bridge = expanded.cells.find(c => c.kind === "bridge")!;
                expect(bridge).toMatchObject({ parent: rootCell, startLevel: 1, endLevel: 1, from: 0, to: 1 });
                expect(bridge.key).toEqual(view.cells.find(c => c.kind === "bridge")!.key);

                // Only the members, grouped again by the same rules, fill the extent.
                const below = expanded.cells.filter(c => c.parent === bridge);
                expect(below.map(c => c.node.name)).toEqual(["f", "g", "other"]);
                expect(below.every(c => c.startLevel === 2)).toBe(true);
                expect(below[2].to).toBeCloseTo(1);
                expect(expanded.cells.some(c => ["a", "d", "e"].includes(c.node.name))).toBe(false);
            });

            it("should keep the same parent as root cell for a group inside an expanded group", () => {
                const { root, layout, group } = setup();
                const inner = layout.compute(group.node).cells.find(c => c.kind === "other")!;
                const nested = layout.compute(inner.node);

                const rootCell = nested.cells.find(c => c.key === nested.rootKey)!;
                expect(rootCell).toMatchObject({ node: root, part: inner.node, startLevel: 0 });
                expect(nested.cells.filter(c => c.kind === "node" && c !== rootCell).map(c => c.node.name))
                    .toEqual(["h", "i"]);
                expect(layout.dataParentOf(inner.node)).toBe(root);
            });

            it("should count the level of the parent as the first level of the view", () => {
                const { root, layout, group } = setup();
                const placement = layout.place(group.node);
                const limited = layout.view(placement, 1);
                expect(limited.levels).toEqual([0, 1]);
                expect(limited.cells.find(c => c.node === root)!.endLevel).toEqual(0);

                const capped = layoutFor(data, custom, { enableGrouping: true, groupMaxChildren: 2, maxLevels: 2 });
                const other = capped.layout.place(capped.root).cells.find(c => c.kind === "other")!;
                expect(capped.layout.compute(other.node).levels).toEqual([0, 1]);
            });
        });

        it("should form a unit within the unit for children that skip two levels", () => {
            const data: DataNodeLike = {
                name: "root", count: 10, selfCount: 0, children: [
                    { name: "a", count: 5, selfCount: 5 },
                    { name: "b", count: 3, selfCount: 3 },
                    { name: "c", count: 2, selfCount: 2 }
                ]
            };
            const { root, layout } = layoutFor(data, levels, { hideEmptyLevels: false });
            const view = layout.compute(root);

            const outer = view.cells.find(c => c.kind === "bridge" && c.parent?.node === root)!;
            expect(outer).toMatchObject({ startLevel: 1, endLevel: 1 });
            const inner = view.cells.find(c => c.kind === "bridge" && c.parent === outer)!;
            expect(inner).toMatchObject({ startLevel: 2, endLevel: 2 });
            expect(cellNamed(view.cells, "b").parent).toBe(outer);
            expect(cellNamed(view.cells, "c").parent).toBe(inner);
            expect(cellNamed(view.cells, "c").startLevel).toEqual(3);

            // Zooming into a member of a unit lays it out as any root.
            expect(layout.compute(root.children[2]).cells.map(c => c.node.name)).toEqual(["c"]);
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

        it("should never make larger children smaller, whatever the sort order", () => {
            const byName = {
                enableGrouping: true,
                compare: (a: DataNode, b: DataNode) => a.name.localeCompare(b.name)
            };

            // No group to pay for the small children: everything stays to scale.
            const probe: DataNodeLike = {
                name: "root", count: 100, selfCount: 0, children: [
                    { name: "a", count: 2, selfCount: 2 },
                    { name: "b", count: 60, selfCount: 60 },
                    { name: "c", count: 1, selfCount: 1 },
                    { name: "d", count: 37, selfCount: 37 }
                ]
            };
            const levels = { root: 0, a: 1, b: 1, c: 1, d: 1, e: 1 };
            const plain = layoutFor(probe, levels, byName);
            const cells = childrenOfRoot(plain.layout.compute(plain.root, 0, 0.05));
            expect(cells.map(c => c.node.name)).toEqual(["a", "b", "c", "d"]);
            expect(cells.map(extentOf)).toEqual([0.02, 0.6, 0.01, 0.37].map(x => expect.closeTo(x, 9)));

            // A group pays: the small ones get the minimum, in drawing order, and b keeps its share.
            const withGroup: DataNodeLike = {
                name: "root", count: 100, selfCount: 0, children: [
                    { name: "a", count: 3, selfCount: 3 },
                    { name: "b", count: 50, selfCount: 50 },
                    { name: "c", count: 2, selfCount: 2 },
                    { name: "d", count: 40, selfCount: 40 },
                    { name: "e", count: 5, selfCount: 5 }
                ]
            };
            const grouped = layoutFor(withGroup, levels, { ...byName, groupMaxChildren: 3 });
            const groupedCells = childrenOfRoot(grouped.layout.compute(grouped.root, 0, 0.05));
            expect(groupedCells.map(c => c.node.name)).toEqual(["a", "b", "c", "other"]);
            expect(groupedCells.map(extentOf)).toEqual([0.05, 0.5, 0.05, 0.4].map(x => expect.closeTo(x, 9)));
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
                const count = children.reduce((total, c) => total + c.count, 0) + self;
                return { name, count, selfCount: self, children };
            };
            return grow("g", 0);
        };

        const settings = [
            { enableGrouping: true, minExtent: 2 / 500, minNodeExtent: 0 },
            { enableGrouping: true, minExtent: 2 / 500, minNodeExtent: 18 / 500 },
            { enableGrouping: false, minExtent: 2 / 500, minNodeExtent: 0 },
            { enableGrouping: false, minExtent: 0, minNodeExtent: 18 / 500 }
        ];

        const trees = { taxonomy: taxonomyObject as DataNodeLike, generated: generated() };
        for (const [name, data] of Object.entries(trees)) {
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
