import DataNode from "./../../DataNode";

/**
 * What a cell stands for: a node of the data, a group of small children of one parent ("other"), or the levels a
 * hierarchy skips between a parent and a child ("bridge", drawn in the color of the parent over the band of the child).
 */
export type IcicleCellKind = "node" | "other" | "bridge";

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
     * The node the cell stands for: for a group, the node the layout made for it; for a bridge, the parent.
     */
    node: DataNode;

    /**
     * The cell of the nearest ancestor that has a cell in the same view. For a bridge, the cell of the parent.
     */
    parent: IcicleCell | null;

    startLevel: number;
    endLevel: number;

    /**
     * Start and end of the cell along the count axis, as fractions of the extent of the root of the view.
     */
    from: number;
    to: number;

    /**
     * The extent of the cell divided by the extent its count gives it within its parent: above 1 for a node enlarged
     * to the minimum node extent, below 1 for a group that gave up room for that.
     */
    scale: number;

    /**
     * True for a node in the last level of the view that has descendants in later levels.
     */
    hiddenLevels: boolean;
}

export interface IcicleView {
    root: DataNode;

    /**
     * The key of the cell of the root, or "" when the root has no cell.
     */
    rootKey: string;

    /**
     * Node and group cells (parents before children), then bridges.
     */
    cells: IcicleCell[];

    /**
     * The levels that get a column, in ascending order.
     */
    levels: number[];
}

/**
 * A group of small children, made by the layout.
 */
export interface IcicleGroup {
    key: string;
    level: number;
    parent: DataNode;
    members: DataNode[];
}

export interface IcicleLayoutOptions {
    /**
     * The level of a node, or null for a node that gets no cell. A level is larger than the level of every ancestor.
     */
    levelOf: (node: DataNode) => number | null;
    compare: (a: DataNode, b: DataNode) => number;
    enableGrouping: boolean;
    groupMinShare: number;
    groupMaxChildren: number;
    otherLabel: string;
    maxLevels: number | undefined;
    hideEmptyLevels: boolean;
}

/**
 * The cells of a root before the levels of the view are known.
 */
export interface IciclePlacement {
    root: DataNode;
    cells: IcicleCell[];

    /**
     * For each cell, the first level at which a descendant gets a cell, or null.
     */
    next: Map<IcicleCell, number | null>;
}

/**
 * Computes which cells an icicle draws for a given root, and where.
 *
 * The visible children of a node divide its extent in proportion to their counts, in sort order, followed by the
 * group of small children. The visible children of a node are its nearest descendants that get a cell: a node without
 * a level is looked through, and its children count as children of the node. They are sorted, grouped and sized as one
 * list, so that under every cell the order and the group are those of the cells that are drawn. The part of a count that is in no child takes no room. A group starts at the first level of the
 * children of its parent and covers every level up to the last level of the view.
 */
export default class IcicleLayout {
    private readonly groups: WeakMap<DataNode, IcicleGroup> = new WeakMap();

    constructor(private readonly options: IcicleLayoutOptions) {}

    /**
     * The group a node was made for by this layout, if any.
     */
    public groupOf(node: DataNode): IcicleGroup | undefined {
        return this.groups.get(node);
    }

    /**
     * Places the cells of a root and limits them to the levels of the view in one go.
     */
    public compute(root: DataNode, minExtent: number = 0, minNodeExtent: number = 0, levelLimit: number = Infinity) {
        return this.view(this.place(root, minExtent, minNodeExtent), levelLimit);
    }

    /**
     * Places the cells below a root.
     *
     * @param root The node that fills the view. This can be a group node made by an earlier call.
     * @param minExtent Nothing is placed below a cell smaller than this fraction of the root.
     * @param minNodeExtent The minimum extent of a named child (see `divide`). 0 keeps every child to scale.
     */
    public place(root: DataNode, minExtent: number = 0, minNodeExtent: number = 0): IciclePlacement {
        const cells: IcicleCell[] = [];
        const next: Map<IcicleCell, number | null> = new Map();

        const visit = (node: DataNode, from: number, to: number, parent: IcicleCell | null, scale: number) => {
            if (to - from <= 0) {
                return;
            }

            const isRoot = node === root;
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
                next.set(cell, this.firstLevelBelow(node));
            }

            // A group that is not the root covers the nodes it holds.
            if (!isRoot && (group || to - from < minExtent)) {
                return;
            }

            const owner = cell ?? parent;
            const division = this.divide(node, to - from, minExtent, minNodeExtent);
            let position = from;

            division.named.forEach((child: DataNode, i: number) => {
                const size = division.sizes[i];
                visit(child, position, position + size, owner, size / (child.count * division.unit));
                position += size;
            });

            if (division.grouped.length > 0) {
                const count = sum(division.grouped);
                const level = this.firstLevelBelow(node);
                if (level !== null) {
                    const groupNode = new DataNode(-1, this.options.otherLabel, division.grouped, count, 0, {});
                    this.groups.set(groupNode, {
                        key: `${this.groups.get(node)?.key ?? node.id}/other`,
                        level,
                        parent: node,
                        members: division.grouped
                    });
                    visit(groupNode, position, position + division.groupSize, owner,
                        division.groupSize / (count * division.unit));
                }
            }
        };

        visit(root, 0, 1, null, 1);
        return { root, cells, next };
    }

    /**
     * Limits a placement to the levels up to `levelLimit` (and `maxLevels` from the root), ends every cell at the
     * level before its first descendant or at the last level, and adds the bridges.
     */
    public view(placement: IciclePlacement, levelLimit: number = Infinity): IcicleView {
        const { root, cells, next } = placement;
        if (cells.length === 0) {
            return { root, rootKey: "", cells: [], levels: [] };
        }

        const rootCell = cells.find(c => c.node === root);
        const firstLevel = rootCell?.startLevel ?? cells.reduce((min, c) => Math.min(min, c.startLevel), Infinity);
        const maxLevel = this.options.maxLevels === undefined ? Infinity : firstLevel + this.options.maxLevels - 1;
        const lastAllowed = Math.min(levelLimit, maxLevel);

        const copies: Map<IcicleCell, IcicleCell> = new Map();
        for (const cell of cells) {
            if (cell.startLevel > lastAllowed) {
                continue;
            }
            const below = next.get(cell) ?? null;
            const end = below === null ? cell.startLevel : Math.max(cell.startLevel, Math.min(below - 1, lastAllowed));
            copies.set(cell, {
                ...cell,
                parent: cell.parent ? copies.get(cell.parent) ?? null : null,
                endLevel: end,
                hiddenLevels: cell.kind === "node" && below !== null && below > lastAllowed
            });
        }
        const visible = Array.from(copies.values());

        let levels: number[];
        if (this.options.hideEmptyLevels) {
            levels = Array.from(new Set(visible.map(c => c.startLevel))).sort((a, b) => a - b);
        } else {
            const last = visible.reduce((max, c) => Math.max(max, c.endLevel), firstLevel);
            levels = [];
            for (let level = firstLevel; level <= last; level++) {
                levels.push(level);
            }
        }

        const lastLevel = levels[levels.length - 1];
        const bridges: IcicleCell[] = [];
        for (const cell of visible) {
            if (cell.kind === "other" && cell.node !== root) {
                cell.endLevel = lastLevel;
            }
            const p = cell.parent;
            if (p && levels.some(l => l > p.endLevel && l < cell.startLevel)) {
                bridges.push({
                    ...cell,
                    key: `${cell.key}/bridge`,
                    kind: "bridge",
                    node: p.node,
                    parent: p,
                    startLevel: p.endLevel + 1,
                    endLevel: cell.startLevel - 1,
                    scale: 1,
                    hiddenLevels: false
                });
            }
        }

        return { root, rootKey: rootCell ? copies.get(rootCell)!.key : "", cells: visible.concat(bridges), levels };
    }

    /**
     * Decides which visible children of a node keep a cell of their own ("named") and which are grouped, and the extent
     * each gets. This is the only place where group membership is decided. Shares are taken of the count of the node
     * (or of the sum of its visible children, when that is larger); extents divide the extent of the node over the
     * visible children only, so they fill it.
     *
     * - A child goes into the group when its share of the count of the node is below `groupMinShare` or when
     *   `groupMaxChildren` children come before it. No group of one node is formed, and no group of every node: then
     *   the first `groupMaxChildren` nodes (at least one) keep their cell, or all of them without a maximum.
     * - Without a minimum node extent, named children (except the first) smaller than `minExtent` join the group.
     * - With a minimum node extent, as many named children below it as the group can pay for, largest first, are
     *   enlarged to it; the group keeps at least the minimum itself. The rest join the group. Named children at or
     *   above the minimum stay to scale. Without grouping, every child stays to scale.
     */
    public divide(node: DataNode, extent: number, minExtent: number = 0, minNodeExtent: number = 0) {
        const children = this.visibleChildren(node).sort(this.options.compare);
        const unit = extent / (sum(children) || 1);
        const scaled = (nodes: DataNode[]) => sum(nodes) * unit;
        const proportional = (named: DataNode[], grouped: DataNode[]) => ({
            unit,
            named,
            sizes: named.map(n => n.count * unit),
            grouped,
            groupSize: scaled(grouped)
        });

        if (!this.options.enableGrouping) {
            return proportional(children, []);
        }

        let { named, grouped } = this.groupByCount(children, Math.max(node.count, sum(children)));

        const min = minNodeExtent > 0 ? Math.max(minNodeExtent, minExtent) : 0;
        if (min === 0) {
            // The first child always keeps its cell, so that expanding a group always shows more than the group.
            const tiny = named.slice(1).filter(n => n.count * unit < minExtent);
            if (tiny.length > 0 && grouped.length + tiny.length >= 2) {
                grouped = children.filter(n => grouped.includes(n) || tiny.includes(n));
                named = named.filter(n => !tiny.includes(n));
            }
            return proportional(named, grouped);
        }

        if (named.every(n => n.count * unit >= min - 1e-12)) {
            return proportional(named, grouped);
        }

        // The named children are sorted, so the ones below the minimum come last, followed by the grouped children.
        const firstSmall = named.findIndex(n => n.count * unit < min - 1e-12);
        const small = named.slice(firstSmall);
        const after: number[] = new Array(small.length + 1).fill(0);
        for (let j = small.length - 1; j >= 0; j--) {
            after[j] = after[j + 1] + small[j].count * unit;
        }
        const cost: number[] = [0];
        small.forEach((n: DataNode, j: number) => cost.push(cost[j] + min - n.count * unit));

        for (let j = small.length; j >= 0; j--) {
            // The first child never joins the group: when it is not enlarged, it stays to scale.
            const keepsScale = firstSmall === 0 && j === 0 ? 1 : 0;
            const others = small.slice(j + keepsScale);
            const toGroup = grouped.length > 0 || others.length > 1;
            const groupSize = scaled(grouped) + (toGroup ? after[j + keepsScale] : 0);
            const hasGroup = grouped.length > 0 || (toGroup && others.length > 0);
            const fromGroup = hasGroup ? Math.max(0, groupSize - min) : 0;

            if (cost[j] <= fromGroup + 1e-12) {
                const kept = named.slice(0, firstSmall + keepsScale);
                const enlarged = small.slice(0, j);
                const stays = toGroup ? [] : others;
                return {
                    unit,
                    named: kept.concat(enlarged, stays),
                    sizes: kept.map(n => n.count * unit)
                        .concat(enlarged.map(() => min), stays.map(n => n.count * unit)),
                    grouped: toGroup ? others.concat(grouped) : grouped,
                    groupSize: groupSize - cost[j]
                };
            }
        }

        return proportional(named, grouped);
    }

    /**
     * Splits sorted siblings by the count rules of `divide`.
     */
    private groupByCount(children: DataNode[], total: number): { named: DataNode[], grouped: DataNode[] } {
        const { groupMinShare, groupMaxChildren } = this.options;
        const named: DataNode[] = [];
        const grouped: DataNode[] = [];

        children.forEach((child: DataNode, i: number) => {
            const small = total > 0 && child.count / total < groupMinShare;
            (small || i >= groupMaxChildren ? grouped : named).push(child);
        });

        if (grouped.length < 2) {
            return { named: children, grouped: [] };
        }
        if (named.length === 0) {
            const count = Math.max(1, groupMaxChildren);
            return count >= children.length - 1
                ? { named: children, grouped: [] }
                : { named: children.slice(0, count), grouped: children.slice(count) };
        }
        return { named, grouped };
    }

    /**
     * The nearest descendants of a node that get a cell, looking through descendants without a level. The part of the
     * count of a looked-through node that is in none of its children belongs to no visible child.
     */
    public visibleChildren(node: DataNode): DataNode[] {
        const result: DataNode[] = [];
        for (const child of node.children) {
            if (this.levelOfNode(child) !== null) {
                result.push(child);
            } else {
                result.push(...this.visibleChildren(child));
            }
        }
        return result;
    }

    private levelOfNode(node: DataNode): number | null {
        const group = this.groups.get(node);
        return group ? group.level : this.options.levelOf(node);
    }

    /**
     * The lowest level at which a descendant of the node gets a cell.
     */
    private firstLevelBelow(node: DataNode): number | null {
        return this.visibleChildren(node).reduce<number | null>((min, child) => {
            const level = this.levelOfNode(child)!;
            return min === null || level < min ? level : min;
        }, null);
    }
}

function sum(nodes: DataNode[]): number {
    return nodes.reduce((total: number, n: DataNode) => total + n.count, 0);
}
