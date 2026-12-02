import { describe, it, expect } from "vitest";
import DataNode, { DataNodeLike } from "./../../../DataNode";
import IciclePreprocessor from "./../IciclePreprocessor";
import IcicleLayout, { IcicleCell, IcicleLayoutOptions, IcicleView } from "./../IcicleLayout";
import taxonomyObject from "../../../test/resources/taxonomy.json";

type LevelOf = (node: DataNode) => number | null;

/**
 * A layout of the data. The levels are given per name (nodes that are absent or negative get no cell), or as a
 * function of the preprocessed root (see `byDepth`).
 */
function layoutFor(
    data: DataNodeLike,
    levels: Record<string, number> | ((root: DataNode) => LevelOf),
    options: Partial<IcicleLayoutOptions> = {}
) {
    const root = new IciclePreprocessor().preprocessData(data);
    const layout = new IcicleLayout({
        levelOf: typeof levels === "function" ? levels(root) : (node: DataNode) => levels[node.name] >= 0
            ? levels[node.name]
            : null,
        compare: (a: DataNode, b: DataNode) => b.count - a.count,
        enableGrouping: false,
        groupMinShare: 0,
        groupMaxChildren: Infinity,
        otherLabel: "other",
        maxLevels: undefined,
        hideEmptyLevels: true,
        skippedLevels: "bridge",
        ...options
    });
    return { root, layout };
}

/**
 * The depth of every node below a root as its level.
 */
function byDepth(root: DataNode): LevelOf {
    const depth = new Map<DataNode, number>();
    const walk = (node: DataNode, d: number) => {
        depth.set(node, d);
        node.children.forEach(c => walk(c, d + 1));
    };
    walk(root, 0);
    return (node: DataNode) => depth.get(node) ?? null;
}

const ranks = ["superkingdom", "kingdom", "phylum", "class", "order", "family", "genus", "species"];
const byRank = () => (node: DataNode) => {
    const index = ranks.indexOf(node.extra?.rank);
    return index < 0 ? null : index;
};

/**
 * Leaves with the given counts below a root at level 0, all at level 1.
 */
function flat(counts: Record<string, number>): { data: DataNodeLike, levels: Record<string, number> } {
    const children = Object.entries(counts).map(([name, count]) => ({ name, count, selfCount: count }));
    const levels = Object.fromEntries([["root", 0], ...children.map(c => [c.name, 1])]);
    const count = children.reduce((total, c) => total + c.count, 0);
    return { data: { name: "root", count, selfCount: 0, children }, levels };
}

/**
 * Leaves c0, c1, ... with the given counts (see `flat`).
 */
const numbered = (counts: number[]) => flat(Object.fromEntries(counts.map((count, i) => [`c${i}`, count])));

function cellNamed(cells: IcicleCell[], name: string): IcicleCell {
    const cell = cells.find(c => c.node.name === name && c.kind !== "unit");
    expect(cell).toBeDefined();
    return cell!;
}

const extentOf = (cell: IcicleCell) => cell.to - cell.from;
const near = (values: number[]) => values.map(x => expect.closeTo(x, 9));
const namesOf = (cells: IcicleCell[]) => cells.map(c => c.kind === "unit" ? "unit" : c.node.name);
const childrenOf = (view: IcicleView, parent: IcicleCell | null) =>
    view.cells.filter(c => c.parent === parent).sort((a, b) => a.from - b.from);
const childrenOfRoot = (view: IcicleView) => view.cells.filter(c => c.startLevel === 1);
const groupOf = (view: IcicleView) => view.cells.find(c => c.kind === "other");
const rootOf = (view: IcicleView) => view.root;

/**
 * What every view keeps: the children of every cell (and of the view, when its root has no cell) fill it without gaps
 * or overlap; under every cell the named children and units are sorted by count, at most one unit among them, and at
 * most one group, which comes last.
 */
function expectInvariants(view: IcicleView, label: string) {
    const byParent = new Map<IcicleCell | null, IcicleCell[]>();
    for (const cell of view.cells) {
        byParent.set(cell.parent, (byParent.get(cell.parent) ?? []).concat(cell));
    }
    for (const [parent, unsorted] of byParent) {
        const children = unsorted.sort((a, b) => a.from - b.from);
        if (parent === null && view.rootKey) {
            continue;
        }
        let position = parent?.from ?? 0;
        for (const child of children) {
            expect(child.from, label).toBeCloseTo(position, 9);
            position = child.to;
        }
        expect(position, label).toBeCloseTo(parent?.to ?? 1, 9);

        const named = children.filter(c => c.kind !== "other");
        named.slice(1).forEach((c, i) => expect(c.node.count, label).toBeLessThanOrEqual(named[i].node.count));
        expect(children.filter(c => c.kind === "unit").length, label).toBeLessThanOrEqual(1);
        const others = children.filter(c => c.kind === "other");
        expect(others.length, label).toBeLessThanOrEqual(1);
        if (others.length === 1) {
            expect(children[children.length - 1], label).toBe(others[0]);
        }
    }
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
            // The unit of y covers the skipped levels, and y hangs below it.
            const unit = y.parent!;
            expect(unit).toMatchObject({ kind: "unit", startLevel: 1, endLevel: 2, to: 1 });
            expect(unit.from).toBeCloseTo(0.6);
            expect(unit.parent).toBe(cellNamed(view.cells, "root"));
            expect(unit.node.children).toEqual([root.children[1]]);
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

        it("should give nodes with the same id cells of their own", () => {
            const data: DataNodeLike = {
                id: 1, name: "root", count: 10, selfCount: 0, children: [
                    { id: 7, name: "x", count: 6, selfCount: 6 },
                    { id: 7, name: "y", count: 4, selfCount: 4 }
                ]
            };
            const { root, layout } = layoutFor(data, { root: 0, x: 1, y: 1 });
            const view = layout.compute(root);

            expect(cellNamed(view.cells, "x").key).not.toEqual(cellNamed(view.cells, "y").key);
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
    });

    describe("grouping", () => {
        const grouping = { enableGrouping: true };

        it("should group children below the minimum share after the others, up to the last level", () => {
            const { data, levels } = numbered([50, 40, 5, 3, 2]);
            const { root, layout } = layoutFor(data, levels, { ...grouping, groupMinShare: 0.06 });
            const view = layout.compute(root);

            expect(namesOf(childrenOfRoot(view))).toEqual(["c0", "c1", "other"]);
            const other = groupOf(view)!;
            expect(other.node.count).toEqual(10);
            expect(other.node.children.map(n => n.name)).toEqual(["c2", "c3", "c4"]);
            expect(other.from).toBeCloseTo(0.9);
            expect(other.to).toBeCloseTo(1);
        });

        it("should group the children after the maximum number, and apply both rules together", () => {
            const { data, levels } = numbered([30, 30, 30, 5, 5]);
            const max = layoutFor(data, levels, { ...grouping, groupMaxChildren: 2 });
            expect(namesOf(childrenOfRoot(max.layout.compute(max.root)))).toEqual(["c0", "c1", "other"]);

            const both = layoutFor(data, levels, { ...grouping, groupMinShare: 0.1, groupMaxChildren: 4 });
            expect(groupOf(both.layout.compute(both.root))!.node.children.map(n => n.name)).toEqual(["c3", "c4"]);
        });

        it("should form no group of one node and no group of every node", () => {
            const one = numbered([60, 39, 1]);
            const single = layoutFor(one.data, one.levels, { ...grouping, groupMinShare: 0.05 });
            expect(groupOf(single.layout.compute(single.root))).toBeUndefined();

            const every = numbered([4, 3, 3, 2, 1]);
            const capped = layoutFor(every.data, every.levels, {
                ...grouping,
                groupMinShare: 0.5,
                groupMaxChildren: 2
            });
            expect(namesOf(childrenOfRoot(capped.layout.compute(capped.root)))).toEqual(["c0", "c1", "other"]);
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
            const members = other.node.children;
            expect(members.map(n => n.name)).toEqual(["w", ""]);
            expect(layout.unitOf(members[1])!.parent).toBe(root);
            // The nodes of the data in the group, with the unit replaced by its members.
            expect(layout.dataMembersOf(other.node).map(n => n.name)).toEqual(["w", "y", "z"]);

            // Expanding the group shows the unit again, with y and z below it.
            const expanded = layout.compute(other.node);
            const unit = expanded.cells.find(c => c.kind === "unit")!;
            expect(namesOf(childrenOf(expanded, unit))).toEqual(["y", "z"]);
        });

        it("should group children too small to draw, but never the first one", () => {
            const { data, levels } = numbered([98, 1, 1]);
            const { root, layout } = layoutFor(data, levels, grouping);
            expect(namesOf(childrenOfRoot(layout.compute(root, 0.015)))).toEqual(["c0", "other"]);

            const tiny = numbered([1, 1, 1]);
            const all = layoutFor(tiny.data, tiny.levels, grouping);
            expect(namesOf(childrenOfRoot(all.layout.compute(all.root, 0.5)))).toEqual(["c0", "other"]);
        });

        it("should group the children too small to draw by the rule of the minimum node extent", () => {
            // Without a minimum node extent, the named children after the first that are smaller than the minimum
            // extent join the group, if that makes a group of at least two.
            const reference = (counts: number[], maxChildren: number, minExtent: number) => {
                const total = counts.reduce((a, b) => a + b, 0);
                let named = counts.map((_c, i) => i);
                let grouped = named.filter(i => i >= maxChildren);
                if (grouped.length < 2) {
                    grouped = [];
                }
                named = named.filter(i => !grouped.includes(i));
                const tiny = named.slice(1).filter(i => counts[i] / total < minExtent);
                if (tiny.length > 0 && grouped.length + tiny.length >= 2) {
                    grouped = counts.map((_c, i) => i).filter(i => grouped.includes(i) || tiny.includes(i));
                    named = named.filter(i => !tiny.includes(i));
                }
                return { named: named.map(i => `c${i}`), grouped: grouped.map(i => `c${i}`) };
            };
            const cases: [number[], number, number][] = [
                [[90, 5, 3, 1, 1], Infinity, 0.02],
                [[90, 9, 1], Infinity, 0.05],
                [[50, 20, 10, 10, 5, 5], 3, 0.08],
                [[40, 30, 20, 4, 3, 2, 1], 5, 0.025],
                [[1, 1, 1, 1], Infinity, 0.3],
                [[70, 10, 10, 10], 2, 0]
            ];
            for (const [counts, maxChildren, minExtent] of cases) {
                const { data, levels } = numbered(counts);
                const { root, layout } = layoutFor(data, levels, { ...grouping, groupMaxChildren: maxChildren });
                const division = layout.divide(root, 1, minExtent);
                expect({
                    named: division.named.map(n => n.name),
                    grouped: division.grouped.map(n => n.name)
                }, JSON.stringify(counts)).toEqual(reference(counts, maxChildren, minExtent));
            }
        });

        it("should lay out a group below the cell of its parent, and show more of it on every expansion", () => {
            const { data, levels } = numbered(Array.from({ length: 40 }, () => 1));
            const { root, layout } = layoutFor(data, levels, { ...grouping, groupMinShare: 0.05, groupMaxChildren: 6 });

            const first = groupOf(layout.compute(root))!;
            let other: IcicleCell | undefined = first;
            let steps = 0;
            while (other) {
                const view = layout.compute(other.node);
                expect(view.cells.filter(c => c.kind === "node" && c.node !== root).length).toBeGreaterThan(0);
                other = groupOf(view);
                steps++;
            }
            expect(steps).toEqual(6);

            // The root cell is the parent of the group, at its own level, over the whole extent, with the key of its
            // cell in the view the group came from; below it, only the members of the group.
            const expanded = layout.compute(first.node);
            const rootCell = expanded.cells.find(c => c.key === expanded.rootKey)!;
            expect(rootCell).toMatchObject({ node: root, expandedGroup: first.node, kind: "node", startLevel: 0 });
            expect(rootCell).toMatchObject({ from: 0, to: 1 });
            expect(rootCell.key).toEqual(layout.compute(root).rootKey);
            const members = new Set(first.node.children);
            expect(childrenOf(expanded, rootCell).filter(c => c.kind === "node").every(c => members.has(c.node)))
                .toBe(true);
            expect(layout.groupOf(first.node)!.zoomOutTo).toBe(root);
        });

        it("should show the members of a group whose parent has no level without a root cell or its level", () => {
            const { data, levels } = numbered([50, 30, 10, 5, 5]);
            const { root, layout } = layoutFor(data, { ...levels, root: -1 }, { ...grouping, groupMaxChildren: 2 });
            const group = groupOf(layout.compute(root))!;
            const expanded = layout.compute(group.node);

            expect(expanded.rootKey).toEqual("");
            expect(expanded.levels).toEqual([1]);
            expect(namesOf(expanded.cells)).toEqual(["c2", "c3", "c4"]);
            expect(layout.groupOf(group.node)!.zoomOutTo).toBe(root);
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

        it("should sort the visible children of a cell as one list", () => {
            const { root, layout } = layoutFor(lineage, lineageLevels, { hideEmptyLevels: false });
            const view = layout.compute(root);

            // G skips a level and forms a unit of 4, sorted between P and C.
            const m = cellNamed(view.cells, "M");
            expect(namesOf(childrenOf(view, m))).toEqual(["P", "unit", "C", "S"]);
            expectInvariants(view, "lineage");
        });

        it("should group the visible children of a cell into one group that comes last", () => {
            const { root, layout } = layoutFor(lineage, lineageLevels, {
                hideEmptyLevels: false,
                enableGrouping: true,
                groupMaxChildren: 2
            });
            const view = layout.compute(root);

            const under = childrenOf(view, cellNamed(view.cells, "M"));
            expect(namesOf(under)).toEqual(["P", "unit", "other"]);
            const group = layout.groupOf(under[2].node)!;
            expect(under[2].node.children.map(n => n.name)).toEqual(["C", "S"]);
            expect(group.parent.name).toEqual("M");

            // Expanding the group shows those visible children, sorted, below M.
            const expanded = layout.compute(under[2].node);
            expect(namesOf(childrenOf(expanded, cellNamed(expanded.cells, "M")))).toEqual(["C", "S"]);
            expectInvariants(expanded, "expanded");
        });

        it("should join only real skipped levels, and show the visible children of a root without a level", () => {
            const { root, layout } = layoutFor(lineage, lineageLevels, { hideEmptyLevels: false });
            const view = layout.compute(root);

            // G starts at level 3 below M (level 1): level 2 is skipped for G; E and L are not levels.
            const units = view.cells.filter(c => c.kind === "unit");
            expect(units).toHaveLength(1);
            expect(units[0]).toMatchObject({ startLevel: 2, endLevel: 2, parent: cellNamed(view.cells, "M") });
            expect(cellNamed(view.cells, "M").endLevel).toEqual(1);

            const e = root.children[0].children.find(c => c.name === "E")!;
            const zoomed = layout.compute(e);
            expect(zoomed.rootKey).toEqual("");
            expect(namesOf(zoomed.cells)).toEqual(["P", "S"]);
            expect(zoomed.cells[1].to).toBeCloseTo(1);
        });

        it("should zoom out of a group under a root without a level to that root, and show no level for it", () => {
            const children = flat({ o1: 50, o2: 30, o3: 10, o4: 6, o5: 4 }).data.children!;
            const data: DataNodeLike = {
                name: "root", count: 100, selfCount: 0, children: [{
                    name: "M", count: 100, selfCount: 0, children: [{ name: "E", count: 100, selfCount: 0, children }]
                }]
            };
            const { root, layout } = layoutFor(data, { root: 0, M: 1, o1: 2, o2: 2, o3: 2, o4: 2, o5: 2 }, {
                enableGrouping: true,
                groupMaxChildren: 2
            });
            const e = root.children[0].children[0];
            const group = groupOf(layout.compute(e))!;

            expect(layout.groupOf(group.node)!.zoomOutTo).toBe(e);
            const expanded = layout.compute(group.node);
            expect(expanded.rootKey).toEqual("");
            expect(expanded.levels).toEqual([2]);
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
            const { root, layout } = layoutFor(data, levels, { hideEmptyLevels: false });
            const view = layout.compute(root);

            const unit = view.cells.find(c => c.kind === "unit")!;
            expect(unit).toMatchObject({ startLevel: 1, endLevel: 1, from: 0 });
            expect(unit.to).toBeCloseTo(8 / 13);
            expect(namesOf(childrenOf(view, unit))).toEqual(["e", "d", "f", "g"]);

            // A custom comparator compares the unit as a node without a name, with the total as its count.
            const byName = layoutFor(data, levels, {
                hideEmptyLevels: false,
                compare: (x: DataNode, y: DataNode) => x.name.localeCompare(y.name)
            });
            expect(byName.layout.compute(byName.root).cells.find(c => c.kind === "unit")!.from).toEqual(0);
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
            const { root, layout } = layoutFor(data, levels, { enableGrouping: true, groupMaxChildren: 2 });
            const view = layout.compute(root);

            // The unit of 50 is one child: with a, two children, so nothing of the root is grouped.
            expect(view.cells.filter(c => c.kind === "other" && c.parent?.node === root)).toHaveLength(0);
            // Inside the unit, two members keep a cell and the rest go into the unit's own "other", last.
            const unit = view.cells.find(c => c.kind === "unit")!;
            const inside = childrenOf(view, unit);
            expect(namesOf(inside)).toEqual(["d", "e", "other"]);
            expect(inside[2]).toMatchObject({ startLevel: 2 });
            expect(inside[2].to).toBeCloseTo(unit.to);
            expect(inside[2].node.children.map(n => n.name)).toEqual(["f", "g"]);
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
            const setup = (options: Partial<IcicleLayoutOptions> = {}) => {
                const { root, layout } = layoutFor(data, custom, { enableGrouping: true, groupMaxChildren: 2,
                    ...options });
                const placement = layout.place(root);
                const view = layout.view(placement);
                const group = placement.cells.find(c => c.kind === "other")!;
                return { root, layout, view, group };
            };

            it("should show the members below the parent at its own level, joined by the unit", () => {
                const { root, layout, view, group } = setup();
                expect(group.node.children.map(n => n.name)).toEqual(["f", "g", "h", "i"]);

                const expanded = layout.compute(group.node);
                expect(expanded.levels).toEqual([0, 1, 2]);
                const rootCell = expanded.cells.find(c => c.key === expanded.rootKey)!;
                expect(rootCell).toMatchObject({ node: root, expandedGroup: group.node, startLevel: 0, endLevel: 0 });
                expect(rootCell.key).toEqual(view.rootKey);

                // The unit spans the skipped level and keeps its key, so that it stays the same element.
                const unit = expanded.cells.find(c => c.kind === "unit")!;
                expect(unit).toMatchObject({ parent: rootCell, startLevel: 1, endLevel: 1, from: 0, to: 1 });
                expect(unit.key).toEqual(view.cells.find(c => c.kind === "unit")!.key);

                // Only the members, grouped again by the same rules, fill the extent.
                const below = childrenOf(expanded, unit);
                expect(namesOf(below)).toEqual(["f", "g", "other"]);
                expect(below.every(c => c.startLevel === 2)).toBe(true);
                expect(expanded.cells.some(c => ["a", "d", "e"].includes(c.node.name))).toBe(false);
            });

            it("should keep the same parent as root cell for a group inside an expanded group", () => {
                const { root, layout, group } = setup();
                const inner = groupOf(layout.compute(group.node))!;
                const nested = layout.compute(inner.node);

                const rootCell = nested.cells.find(c => c.key === nested.rootKey)!;
                expect(rootCell).toMatchObject({ node: root, expandedGroup: inner.node, startLevel: 0 });
                expect(namesOf(nested.cells.filter(c => c.kind === "node" && c !== rootCell))).toEqual(["h", "i"]);
                expect(layout.dataParentOf(inner.node)).toBe(root);
                expect(layout.groupOf(inner.node)!.zoomOutTo).toBe(group.node);
            });

            it("should zoom out of a group inside a unit inside an expanded group to that group", () => {
                // P holds a, b and w at level 2 and y1..y5 at level 3: the unit of the y's is grouped with w.
                const lineage: DataNodeLike = {
                    name: "root", count: 100, selfCount: 0, children: [{
                        name: "P", count: 100, selfCount: 0, children: [
                            ...Object.entries({ a: 60, b: 25, w: 7, y1: 3, y2: 2, y3: 1, y4: 1, y5: 1 })
                                .map(([name, count]) => ({ name, count, selfCount: count }))
                        ]
                    }]
                };
                const lineageLevels = { root: 0, P: 1, a: 2, b: 2, w: 2, y1: 3, y2: 3, y3: 3, y4: 3, y5: 3 };
                const { root, layout } = layoutFor(lineage, lineageLevels, { enableGrouping: true,
                    groupMaxChildren: 2 });
                const outer = groupOf(layout.compute(root))!;
                const inner = groupOf(layout.compute(outer.node))!;

                expect(layout.unitOf(layout.groupOf(inner.node)!.parent)).toBeDefined();
                expect(layout.groupOf(inner.node)!.zoomOutTo).toBe(outer.node);
                expect(layout.dataMembersOf(outer.node).map(n => n.name)).toEqual(["y1", "y2", "y3", "y4", "y5", "w"]);
            });

            it("should count the level of the parent as the first level of the view", () => {
                const { layout, group } = setup({ hideEmptyLevels: false });
                const placement = layout.place(group.node);
                // The unit of the root cell is never cut off: the levels reach its members.
                expect(layout.view(placement, 0).levels).toEqual([0, 1, 2]);

                const capped = setup({ maxLevels: 2 });
                expect(capped.layout.compute(capped.group.node).levels).toEqual([0, 1]);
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

            const outer = view.cells.find(c => c.kind === "unit" && c.parent?.node === root)!;
            expect(outer).toMatchObject({ startLevel: 1, endLevel: 1 });
            const inner = view.cells.find(c => c.kind === "unit" && c.parent === outer)!;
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
            const large = numbered([50, 30, 20]);
            const a = layoutFor(large.data, large.levels, { enableGrouping: true });
            expect(childrenOfRoot(a.layout.compute(a.root, 0, 0.1)).map(extentOf)).toEqual(near([0.5, 0.3, 0.2]));

            const small = numbered([50, 30, 10, 5, 5]);
            const b = layoutFor(small.data, small.levels);
            expect(childrenOfRoot(b.layout.compute(b.root, 0, 0.08)).map(extentOf))
                .toEqual(near([0.5, 0.3, 0.1, 0.05, 0.05]));
        });

        it("should take the room from the group, which keeps the minimum, and never from larger children", () => {
            const { data, levels } = numbered([60, 20, 5, 5, 5, 5]);
            const { root, layout } = layoutFor(data, levels, { enableGrouping: true, groupMaxChildren: 3 });
            const cells = childrenOfRoot(layout.compute(root, 0, 0.1));

            expect(namesOf(cells)).toEqual(["c0", "c1", "c2", "other"]);
            expect(cells.map(extentOf)).toEqual(near([0.6, 0.2, 0.1, 0.1]));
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
            const plain = flat({ a: 2, b: 60, c: 1, d: 37 });
            const one = layoutFor(plain.data, plain.levels, byName);
            const cells = childrenOfRoot(one.layout.compute(one.root, 0, 0.05));
            expect(namesOf(cells)).toEqual(["a", "b", "c", "d"]);
            expect(cells.map(extentOf)).toEqual(near([0.02, 0.6, 0.01, 0.37]));

            // A group pays: the small ones get the minimum, in drawing order, and b keeps its share.
            const withGroup = flat({ a: 3, b: 50, c: 2, d: 40, e: 5 });
            const two = layoutFor(withGroup.data, withGroup.levels, { ...byName, groupMaxChildren: 3 });
            const groupedCells = childrenOfRoot(two.layout.compute(two.root, 0, 0.05));
            expect(namesOf(groupedCells)).toEqual(["a", "b", "c", "other"]);
            expect(groupedCells.map(extentOf)).toEqual(near([0.05, 0.5, 0.05, 0.4]));
        });

        it("should give the minimum to fewer children, largest first, and group the rest", () => {
            const { data, levels } = numbered([10, 9, 8, 7, 6, 5, 4, 3, 2, 1]);
            const { root, layout } = layoutFor(data, levels, { enableGrouping: true });
            const cells = childrenOfRoot(layout.compute(root, 0, 0.25));

            expect(namesOf(cells)).toEqual(["c0", "c1", "c2", "other"]);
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
            const genus = numbered(Array.from({ length: 40 }, () => 2));
            const data: DataNodeLike = {
                name: "top", count: 1000, selfCount: 0, children: [
                    { name: "large", count: 920, selfCount: 920 },
                    { ...genus.data, name: "genus" }
                ]
            };
            const { root, layout } = layoutFor(data, byDepth, { enableGrouping: true, groupMaxChildren: 6 });

            const zoomed = layout.compute(root.children.find(c => c.name === "genus")!, 0, 0.05);
            const named = zoomed.cells.filter(c => c.kind === "node" && c.startLevel === 2);
            expect(named).toHaveLength(6);
            named.forEach(c => expect(extentOf(c)).toBeGreaterThanOrEqual(0.05 - 1e-9));

            const expanded = layout.compute(groupOf(zoomed)!.node, 0, 0.05);
            expanded.cells.filter(c => c.kind === "node" && c.startLevel === 2)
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

            const grouped = layoutFor(deep, deepLevels, { hideEmptyLevels: false, enableGrouping: true,
                groupMaxChildren: 1 });
            expect(groupOf(grouped.layout.compute(grouped.root, 0, 0, 1))!.hiddenLevels).toBe(false);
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

        it("should mark a node whose unit is cut off, and reach the members of the units of the root", () => {
            const data: DataNodeLike = {
                name: "root", count: 10, selfCount: 0, children: [{
                    name: "P", count: 10, selfCount: 0, children: [
                        { name: "x", count: 6, selfCount: 6 },
                        { name: "y", count: 4, selfCount: 4 }
                    ]
                }]
            };
            const { root, layout } = layoutFor(data, { root: 0, P: 1, x: 2, y: 3 }, { hideEmptyLevels: false });

            // Three of the four levels: the unit of y is cut off, so P has hidden levels.
            const cut = layout.compute(root, 0, 0, 2);
            expect(cut.levels).toEqual([0, 1, 2]);
            expect(cellNamed(cut.cells, "P").hiddenLevels).toBe(true);
            expect(cut.cells.find(c => c.kind === "unit")!.hiddenLevels).toBe(false);

            // In the view of P, two levels are asked for, but the levels reach y, the member of its unit.
            const p = layout.compute(root.children[0], 0, 0, 2);
            expect(p.levels).toEqual([1, 2, 3]);
            expect(cellNamed(p.cells, "y").startLevel).toEqual(3);
            expect(cellNamed(p.cells, "P").hiddenLevels).toBe(false);
        });
    });

    describe("with empty skipped levels", () => {
        const empty = { skippedLevels: "empty" as const };
        // The same cells, levels and parents as with bridges; only where the nodes end differs.
        const expectSameAsBridge = (data: DataNodeLike, levels: Record<string, number>, hideEmptyLevels: boolean) => {
            const bridge = layoutFor(data, levels, { hideEmptyLevels });
            const gaps = layoutFor(data, levels, { hideEmptyLevels, ...empty });
            const a = bridge.layout.compute(bridge.root);
            const b = gaps.layout.compute(gaps.root);
            expect(b.levels).toEqual(a.levels);
            expect(b.cells.map(c => [namesOf([c])[0], c.kind, c.startLevel, c.from, c.to, c.parent?.key]))
                .toEqual(a.cells.map(c => [namesOf([c])[0], c.kind, c.startLevel, c.from, c.to, c.parent?.key]));
            return b;
        };

        it("should end a node at its own level when some of its children skip levels, and keep the unit", () => {
            const data: DataNodeLike = {
                name: "root", count: 10, selfCount: 0, children: [
                    { name: "x", count: 6, selfCount: 6 },
                    { name: "y", count: 4, selfCount: 0, children: [{ name: "y1", count: 4, selfCount: 4 }] }
                ]
            };
            const view = expectSameAsBridge(data, { root: 0, x: 1, y: 3, y1: 5 }, false);

            expect(view.levels).toEqual([0, 1, 2, 3, 4, 5]);
            expect(cellNamed(view.cells, "root").endLevel).toEqual(0);
            const y = cellNamed(view.cells, "y");
            expect(y).toMatchObject({ startLevel: 3, endLevel: 3 });
            // The unit still holds the place of y in levels 1 and 2, where nothing is drawn.
            expect(y.parent).toMatchObject({ kind: "unit", startLevel: 1, endLevel: 2 });
            expect(y.parent!.from).toBeCloseTo(0.6);
        });

        it("should not let a node whose children all skip levels cover those levels", () => {
            const view = expectSameAsBridge(tree, { root: 0, a: 2, b: 2, b1: 5, b2: 5 }, true);

            expect(view.levels).toEqual([0, 2, 5]);
            expect(cellNamed(view.cells, "root").endLevel).toEqual(0);
            expect(cellNamed(view.cells, "b").endLevel).toEqual(2);
            expect(view.cells.some(c => c.kind === "unit")).toBe(false);
        });

        it("should keep a unit within the unit for children that skip two levels", () => {
            const data: DataNodeLike = {
                name: "root", count: 10, selfCount: 0, children: [
                    { name: "a", count: 5, selfCount: 5 },
                    { name: "b", count: 3, selfCount: 3 },
                    { name: "c", count: 2, selfCount: 2 }
                ]
            };
            const view = expectSameAsBridge(data, { root: 0, a: 1, b: 2, c: 3 }, false);

            const outer = view.cells.find(c => c.kind === "unit" && c.parent?.node === rootOf(view))!;
            const inner = view.cells.find(c => c.kind === "unit" && c.parent === outer)!;
            expect(cellNamed(view.cells, "c")).toMatchObject({ startLevel: 3, endLevel: 3, parent: inner });
            expect(view.cells.filter(c => c.kind === "node").every(c => c.endLevel === c.startLevel)).toBe(true);
        });

        it("should leave the levels directly below the root empty when all its children skip them", () => {
            const { data, levels } = numbered([5, 3]);
            const view = expectSameAsBridge(data, { ...levels, c0: 2, c1: 2 }, false);

            expect(view.levels).toEqual([0, 1, 2]);
            expect(cellNamed(view.cells, "root").endLevel).toEqual(0);
            expect(childrenOfRoot(view)).toEqual([]);

            const bridge = layoutFor(data, { ...levels, c0: 2, c1: 2 }, { hideEmptyLevels: false });
            expect(cellNamed(bridge.layout.compute(bridge.root).cells, "root").endLevel).toEqual(1);
        });

        it("should keep the hidden levels and reach the members of the units of the root", () => {
            const data: DataNodeLike = {
                name: "root", count: 10, selfCount: 0, children: [{
                    name: "P", count: 10, selfCount: 0, children: [
                        { name: "x", count: 6, selfCount: 6 },
                        { name: "y", count: 4, selfCount: 0, children: [{ name: "y1", count: 4, selfCount: 4 }] }
                    ]
                }]
            };
            const { root, layout } = layoutFor(data, { root: 0, P: 1, x: 2, y: 3, y1: 5 },
                { hideEmptyLevels: false, ...empty });

            const cut = layout.compute(root, 0, 0, 2);
            expect(cut.levels).toEqual([0, 1, 2]);
            expect(cellNamed(cut.cells, "P")).toMatchObject({ endLevel: 1, hiddenLevels: true });

            const p = layout.compute(root.children[0], 0, 0, 2);
            expect(p.levels).toEqual([1, 2, 3]);
            expect(cellNamed(p.cells, "y")).toMatchObject({ startLevel: 3, endLevel: 3, hiddenLevels: true });
        });
    });

    describe("in every view", () => {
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
            { enableGrouping: true, groupMinShare: 0.01, groupMaxChildren: Infinity, minExtent: 2 / 500, minNode: 0 },
            { enableGrouping: true, groupMinShare: 0, groupMaxChildren: 6, minExtent: 2 / 500, minNode: 0 },
            { enableGrouping: true, groupMinShare: 0.05, groupMaxChildren: 6, minExtent: 2 / 500, minNode: 22 / 500 },
            { enableGrouping: false, groupMinShare: 0, groupMaxChildren: Infinity, minExtent: 2 / 500, minNode: 0 },
            { enableGrouping: false, groupMinShare: 0, groupMaxChildren: Infinity, minExtent: 0, minNode: 18 / 500 }
        ];
        const trees: [string, DataNodeLike, (root: DataNode) => LevelOf][] = [
            ["taxonomy by rank", taxonomyObject as DataNodeLike, byRank],
            ["taxonomy by depth", taxonomyObject as DataNodeLike, byDepth],
            ["generated tree", generated(), byDepth]
        ];

        for (const [name, data, levels] of trees) {
            it(`should keep the invariants in every view of the ${name}`, () => {
                for (const { minExtent, minNode, ...options } of settings) {
                    const { root, layout } = layoutFor(data, levels, options);
                    // The root, its children, the largest chain down, and the groups of those views, expanded.
                    const roots = [root, ...root.children.filter(c => c.children.length > 0)];
                    for (let deepest = root; deepest.children.some(c => c.children.length > 0);) {
                        deepest = deepest.children.filter(c => c.children.length > 0)
                            .sort((x, y) => y.count - x.count)[0];
                        roots.push(deepest);
                    }
                    const views = roots.map(r => layout.compute(r, minExtent, minNode));
                    const groups = views.flatMap(v => v.cells.filter(c => c.kind === "other").slice(0, 3));
                    views.push(...groups.map(g => layout.compute(g.node, minExtent, minNode)));

                    views.forEach(view => expectInvariants(view, `${name} ${JSON.stringify(options)}`));
                }
            });
        }
    });
});
