import DataNode from "./../../DataNode";
import NodeGrouping from "./../../utilities/NodeGrouping";

/**
 * What a cell of the icicle stands for.
 *
 * - "node": a node of the data.
 * - "other": a group of small children of one parent.
 * - "self": the part of the count of a node that none of its children account for. It belongs to the cell of that
 *   node, or of its nearest ancestor with a cell; without such a cell, it has no parent and covers every level.
 * - "bridge": the part of the band of a child that lies in levels the hierarchy skips between the child and its
 *   parent.
 */
export type IcicleCellKind = "node" | "other" | "self" | "bridge";

/**
 * A rectangle of the icicle, in coordinates that do not depend on the size or the orientation of the drawing.
 */
export interface IcicleCell {
    /**
     * Identifies the cell across views, so that a cell that is drawn before and after a zoom can be animated.
     */
    key: string;

    kind: IcicleCellKind;

    /**
     * The node the cell stands for.
     *
     * - For an "other" cell, a node made for the group: its name is the label of the group, its count is the sum of
     *   the counts of the nodes in the group, its children and `extra.grouped` are those nodes, and
     *   `extra.groupParent` is their parent.
     * - For a "self" cell, a node made for the remainder: it has the name of the node it belongs to, the remainder as
     *   count, and that node as `extra.selfOf`.
     * - For a "bridge" cell, the node of the parent cell.
     */
    node: DataNode;

    /**
     * The cell of the nearest ancestor that has a cell in the same view, or null for a cell without one. For "self"
     * and "bridge" cells, this is the cell they belong to.
     */
    parent: IcicleCell | null;

    /**
     * The first level the cell covers.
     */
    startLevel: number;

    /**
     * The last level the cell covers (inclusive).
     */
    endLevel: number;

    /**
     * Start of the cell along the count axis, as a fraction of the extent of the root of the view.
     */
    from: number;

    /**
     * End of the cell along the count axis, as a fraction of the extent of the root of the view.
     */
    to: number;

    /**
     * The extent of the cell divided by the extent its count would give it within its parent. 1 for a cell that is
     * drawn to scale; above 1 for a node that was enlarged to the minimum node size, below 1 for a group that gave up
     * room for that (see `allocate`).
     */
    scale: number;

    /**
     * True for a "node" cell in the last level of the view that has descendants in levels after it, which are not
     * shown.
     */
    hiddenLevels: boolean;
}

/**
 * The cells that are drawn when a given node is the root of the icicle.
 */
export interface IcicleView {
    root: DataNode;

    /**
     * The key of the cell of the root, if the root has a cell.
     */
    rootKey: string;

    /**
     * The "node" and "other" cells, parents before their children, followed by the "self" and "bridge" cells.
     */
    cells: IcicleCell[];

    /**
     * The levels that get a column, in ascending order.
     */
    levels: number[];
}

export interface IcicleLayoutOptions {
    /**
     * Returns the level of a node, or null for a node that does not get a cell of its own. The level of a node is
     * larger than the level of each of its ancestors.
     */
    levelOf: (node: DataNode) => number | null;

    /**
     * Sort order of siblings.
     */
    compare: (a: DataNode, b: DataNode) => number;

    enableGrouping: boolean;
    groupMinShare: number;
    groupMaxChildren: number;
    otherLabel: string;

    /**
     * The maximum number of levels in a view, counted from the first level of the view. Undefined for no maximum.
     */
    maxLevels: number | undefined;

    /**
     * Should levels at which no cell starts be left out of the view?
     */
    hideEmptyLevels: boolean;

    /**
     * Should the remainder of a node get a "self" cell? If not, the remainder takes no room and the children of the
     * node divide its whole extent.
     */
    showSelf: boolean;

    /**
     * Should the levels a hierarchy skips between a parent and a child get a "bridge" cell? If not, they are left
     * empty.
     */
    showBridges: boolean;
}

/**
 * What the layout knows about a node it made for a group of small children.
 */
interface GroupInfo {
    key: string;
    level: number;
    parent: DataNode;
}

/**
 * Computes which cells an icicle draws for a given root, and where.
 *
 * The extent of a node along the count axis is proportional to its count. Its children are placed in order from the
 * start of that extent, followed by the group of small children. The remainder of a node, the part of its count that
 * none of its children account for, only takes room when it gets a "self" cell (after the group); otherwise the
 * children divide the whole extent of the node, so that every column is filled.
 *
 * A group starts at the first level of the children of its parent, so that it lines up with its siblings, and covers
 * every level up to the last level of the view, since it stands for everything below the nodes it holds. A remainder
 * covers the levels from the one after its node up to the last level of the view.
 */
export default class IcicleLayout {
    private readonly groups: WeakMap<DataNode, GroupInfo> = new WeakMap();

    constructor(private readonly options: IcicleLayoutOptions) {}

    /**
     * Returns the parent of the children in a group node made by this layout, or undefined for any other node.
     */
    public groupParentOf(node: DataNode): DataNode | undefined {
        return this.groups.get(node)?.parent;
    }

    /**
     * @param root The node that fills the view. This can be a group node made by an earlier call.
     * @param minExtent Nothing is laid out below a cell smaller than this fraction of the root along the count axis.
     *                  The cell itself is kept, so that its parent stays filled. With grouping enabled and no minimum
     *                  node extent, children that small join the group of their siblings instead.
     * @param minNodeExtent The minimum extent of a child that keeps a place of its own, as a fraction of the root. 0
     *                      draws every child to scale. See `allocate` for how the room is found.
     * @param levelLimit The last level the view shows, besides the maximum number of levels from the options. Cells
     *                  that start after it are left out, and cells that cover it end at it.
     */
    public compute(
        root: DataNode,
        minExtent: number = 0,
        minNodeExtent: number = 0,
        levelLimit: number = Infinity
    ): IcicleView {
        const cells: IcicleCell[] = [];
        const nextLevels: Map<IcicleCell, number | null> = new Map();
        const remainders: { owner: IcicleCell | null, from: number, to: number, count: number, of: DataNode }[] = [];

        const place = (
            node: DataNode,
            from: number,
            to: number,
            parent: IcicleCell | null,
            isRoot: boolean,
            scale: number = 1
        ) => {
            if (to - from <= 0) {
                return;
            }

            const group = this.groups.get(node);
            const level = group ? (isRoot ? group.level - 1 : group.level) : this.options.levelOf(node);
            let cell: IcicleCell | null = null;

            if (level !== null) {
                cell = {
                    key: group ? group.key : String(node.id),
                    kind: group ? "other" : "node",
                    node,
                    parent,
                    startLevel: level,
                    endLevel: level,
                    from,
                    to,
                    scale,
                    hiddenLevels: false
                };
                cells.push(cell);
                nextLevels.set(cell, this.firstLevelBelow(node));
            }

            // A group that is not the root covers the nodes it holds, and nothing is laid out below a cell smaller than
            // the minimum extent.
            if ((group && !isRoot) || (to - from < minExtent && !isRoot)) {
                return;
            }

            // Without "self" cells, the remainder of a node takes no room: its children divide its whole extent.
            const childSum = node.children.reduce((sum: number, c: DataNode) => sum + c.count, 0);
            const total = this.options.showSelf ? this.childTotal(node) : childSum;
            if (total <= 0 || node.children.length === 0) {
                return;
            }

            const owner = cell ?? parent;
            const unit = (to - from) / total;
            const minNode = minNodeExtent > 0 ? Math.max(minNodeExtent, minExtent) : 0;
            const sorted = this.childrenOf(node, minNode > 0 ? 0 : total * minExtent / (to - from));
            const remainderCount = total - childSum;
            const room = this.allocate(sorted.kept, sorted.grouped, remainderCount, to - from, unit, minNode);

            let position = from;
            room.kept.forEach((child: DataNode, i: number) => {
                place(child, position, position + room.keptSizes[i], owner, false, room.keptSizes[i] / (child.count * unit));
                position += room.keptSizes[i];
            });

            const restCount = room.rest.reduce((sum: number, n: DataNode) => sum + n.count, 0);
            for (const child of room.rest) {
                const size = restCount > 0 ? room.restSize * child.count / restCount : 0;
                place(child, position, position + size, owner, false, size / (child.count * unit));
                position += size;
            }

            if (room.grouped.length > 0) {
                const count = room.grouped.reduce((sum: number, n: DataNode) => sum + n.count, 0);
                const groupLevel = this.firstLevelBelow(node);
                const groupScale = room.groupSize / (count * unit);

                if (groupLevel !== null) {
                    const groupNode = new DataNode(-1, this.options.otherLabel, room.grouped, count, 0, {
                        grouped: room.grouped,
                        groupParent: node,
                        notToScale: groupScale < 1 - 1e-9
                    });
                    this.groups.set(groupNode, {
                        key: `${this.groups.get(node)?.key ?? node.id}/other`,
                        level: groupLevel,
                        parent: node
                    });
                    place(groupNode, position, position + room.groupSize, owner, false, groupScale);
                }
                position += room.groupSize;
            }

            // Not held to the minimum extent: leaving out a thin remainder would leave a gap of the same size.
            if (remainderCount > 0 && to - position > 1e-12) {
                remainders.push({ owner, from: position, to, count: remainderCount, of: node });
            }
        };

        place(root, 0, 1, null, true);

        if (cells.length === 0) {
            return { root, rootKey: "", cells: [], levels: [] };
        }

        const rootCell = cells.find(c => c.node === root);
        const firstLevel = rootCell?.startLevel ?? Math.min(...cells.map(c => c.startLevel));
        const lastAllowed = Math.min(
            levelLimit,
            this.options.maxLevels === undefined ? Infinity : firstLevel + this.options.maxLevels - 1
        );

        const visible = cells.filter(c => c.startLevel <= lastAllowed);

        for (const cell of visible) {
            const next = nextLevels.get(cell);
            cell.endLevel = next === null || next === undefined
                ? cell.startLevel
                : Math.max(cell.startLevel, Math.min(next - 1, lastAllowed));
            cell.hiddenLevels = cell.kind === "node" && next !== null && next !== undefined && next > lastAllowed;
        }

        let levels: number[];
        if (this.options.hideEmptyLevels) {
            levels = Array.from(new Set(visible.map(c => c.startLevel))).sort((a, b) => a - b);
        } else {
            const maxLevel = Math.max(...visible.map(c => c.endLevel));
            levels = [];
            for (let level = firstLevel; level <= maxLevel; level++) {
                levels.push(level);
            }
        }

        const lastLevel = levels[levels.length - 1];
        const covers = (start: number, end: number) => levels.some(l => l >= start && l <= end);

        for (const cell of visible) {
            if (cell.kind === "other" && cell !== rootCell) {
                cell.endLevel = lastLevel;
            }
        }

        const extensions: IcicleCell[] = [];
        const visibleSet = new Set(visible);

        if (this.options.showSelf) {
            for (const r of remainders) {
                // A remainder without a cell to belong to covers every level.
                const startLevel = r.owner ? r.owner.endLevel + 1 : levels[0];
                if ((r.owner && !visibleSet.has(r.owner)) || !covers(startLevel, lastLevel)) {
                    continue;
                }
                extensions.push({
                    key: `${this.groups.get(r.of)?.key ?? r.of.id}/self`,
                    kind: "self",
                    node: new DataNode(-1, r.of.name, [], r.count, r.count, { selfOf: r.of }),
                    parent: r.owner,
                    startLevel,
                    endLevel: lastLevel,
                    from: r.from,
                    to: r.to,
                    scale: 1,
                    hiddenLevels: false
                });
            }
        }

        if (this.options.showBridges) {
            for (const cell of visible) {
                const p = cell.parent;
                if (p && covers(p.endLevel + 1, cell.startLevel - 1)) {
                    extensions.push({
                        key: `${cell.key}/bridge`,
                        kind: "bridge",
                        node: p.node,
                        parent: p,
                        startLevel: p.endLevel + 1,
                        endLevel: cell.startLevel - 1,
                        from: cell.from,
                        to: cell.to,
                        scale: 1,
                        hiddenLevels: false
                    });
                }
            }
        }

        return { root, rootKey: rootCell?.key ?? "", cells: visible.concat(extensions), levels };
    }

    /**
     * Divides the extent of a parent over its children when the named children have a minimum extent.
     *
     * - When every named child is at least the minimum, or the minimum is 0, everything stays to scale.
     * - Named children at or above the minimum always stay to scale, and so does the first child.
     * - The room to bring a smaller named child up to the minimum comes from the group (which keeps at least the
     *   minimum) and from the remainder of the parent when it takes room ("self" cells). Nothing is taken from the
     *   other named children.
     * - As many smaller named children get the minimum as that room pays for, largest first. With grouping enabled,
     *   the others join the group (which then has more room to give); without grouping, they stay to scale.
     *
     * The extents always add up to the extent of the parent.
     *
     * @param kept The named children, largest first.
     * @param grouped The children that the count rules put in the group.
     * @param remainderCount The part of the count of the parent that is in no child.
     * @param extent The extent of the parent.
     * @param unit The extent of one count unit when everything is to scale.
     * @param min The minimum extent of a named child, 0 for none.
     */
    private allocate(kept: DataNode[], grouped: DataNode[], remainderCount: number, extent: number, unit: number, min: number) {
        const size = (nodes: DataNode[]) => nodes.reduce((total: number, n: DataNode) => total + n.count, 0) * unit;
        const proportional = {
            kept,
            keptSizes: kept.map(n => n.count * unit),
            rest: [] as DataNode[],
            restSize: 0,
            grouped,
            groupSize: size(grouped)
        };

        if (min <= 0 || kept.every(n => n.count * unit >= min - 1e-12)) {
            return proportional;
        }

        // The children are sorted, so the ones below the minimum come last, and the children in the group by the
        // count rules come after all of them.
        const firstSmall = kept.findIndex(n => n.count * unit < min - 1e-12);
        const small = kept.slice(firstSmall);
        const grouping = this.options.enableGrouping;
        const remainder = remainderCount * unit;
        const groupedSize = size(grouped);

        // after[j]: the extent of small.slice(j). cost[j]: what it takes to bring small.slice(0, j) up to the minimum.
        const after: number[] = new Array(small.length + 1).fill(0);
        for (let j = small.length - 1; j >= 0; j--) {
            after[j] = after[j + 1] + small[j].count * unit;
        }
        const cost: number[] = [0];
        small.forEach((n: DataNode, j: number) => cost.push(cost[j] + min - n.count * unit));

        // The most smaller children, largest first, whose way up to the minimum the group and remainder can pay. The
        // first child never joins the group: when it is not enlarged, it stays to scale.
        for (let j = small.length; j >= 0; j--) {
            const keepsScale = firstSmall === 0 && j === 0 ? 1 : 0;
            const othersFrom = j + keepsScale;
            const othersCount = small.length - othersFrom;
            const toGroup = grouping && (grouped.length > 0 || othersCount > 1);

            const groupSize = toGroup ? groupedSize + after[othersFrom] : groupedSize;
            const hasGroup = toGroup ? grouped.length + othersCount > 0 : grouped.length > 0;
            const fromGroup = hasGroup ? Math.max(0, groupSize - min) : 0;

            if (cost[j] <= fromGroup + remainder + 1e-12) {
                const large = kept.slice(0, firstSmall + keepsScale);
                const enlarged = small.slice(0, j);
                const others = small.slice(othersFrom);
                const rest = toGroup ? [] : others;
                return {
                    kept: large.concat(enlarged),
                    keptSizes: large.map(n => n.count * unit).concat(enlarged.map(() => min)),
                    rest,
                    restSize: size(rest),
                    grouped: toGroup ? others.concat(grouped) : grouped,
                    groupSize: groupSize - Math.min(cost[j], fromGroup)
                };
            }
        }

        return proportional;
    }

    /**
     * Returns the children of a node in the order in which they are drawn, split into the children that get a place
     * of their own and the children that are merged into one group.
     *
     * @param node The parent.
     * @param minCount With grouping enabled, children with a count below this join the group.
     */
    public childrenOf(node: DataNode, minCount: number = 0): { kept: DataNode[], grouped: DataNode[] } {
        const sorted = node.children.slice().sort(this.options.compare);

        if (!this.options.enableGrouping) {
            return { kept: sorted, grouped: [] };
        }

        const groups = NodeGrouping.group(
            sorted,
            this.childTotal(node),
            (n: DataNode) => n.count,
            this.options.groupMinShare,
            this.options.groupMaxChildren
        );

        // The first child always keeps its place, so that a group never holds every child and expanding a group
        // always shows more than the group itself.
        const tooSmall = groups.kept.slice(1).filter(n => n.count < minCount);
        if (tooSmall.length === 0 || groups.grouped.length + tooSmall.length < 2) {
            return groups;
        }

        return {
            kept: groups.kept.filter(n => !tooSmall.includes(n)),
            grouped: sorted.filter(n => groups.grouped.includes(n) || tooSmall.includes(n))
        };
    }

    /**
     * The count the extents of the children of a node are computed against. This is the count of the node, unless the
     * counts of its children add up to more.
     */
    private childTotal(node: DataNode): number {
        return Math.max(node.count, node.children.reduce((sum: number, c: DataNode) => sum + c.count, 0));
    }

    /**
     * The lowest level at which a descendant of the given node gets a cell, looking through descendants that do not
     * get a cell themselves. Null if no descendant gets a cell.
     */
    private firstLevelBelow(node: DataNode): number | null {
        let result: number | null = null;

        for (const child of node.children) {
            const level = this.levelOfChild(child) ?? this.firstLevelBelow(child);
            if (level !== null && (result === null || level < result)) {
                result = level;
            }
        }

        return result;
    }

    private levelOfChild(node: DataNode): number | null {
        const group = this.groups.get(node);
        return group ? group.level : this.options.levelOf(node);
    }
}
