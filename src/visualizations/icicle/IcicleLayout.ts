import DataNode from "./../../DataNode";

/**
 * What a cell stands for: a node of the data, a group of small children of one parent ("other"), or a unit of the
 * children of one parent that skip a level ("bridge", drawn in the color of the parent over the band of the unit).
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
     * The node the cell stands for: for a group or a unit, the node the layout made for it.
     */
    node: DataNode;

    /**
     * For the root cell of an expanded group, which stands for the parent of the group in the data: the group. Null
     * for every other cell.
     */
    part: DataNode | null;

    /**
     * The cell of the nearest ancestor that has a cell in the same view. The members of a unit have the bridge as their
     * parent cell, and the bridge has the parent of the unit.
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
     * The key of the cell of the root (for an expanded group, the cell of its parent), or "" when the root has no cell.
     */
    rootKey: string;

    /**
     * The cells, parents before their children.
     */
    cells: IcicleCell[];

    /**
     * The levels that get a column, in ascending order.
     */
    levels: number[];
}

/**
 * A unit of the children of a parent that start after its first child column, made by the layout. It is sorted and
 * grouped as one child, with the total count of its members, and drawn as one bridge in the skipped column.
 */
export interface IcicleUnit {
    key: string;
    level: number;
    parent: DataNode;
    members: DataNode[];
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
 * The visible children of a node divide its whole extent in proportion to their counts, in sort order, followed by
 * the group of small children. The part of a count that is in no child takes no room, so a cell shows its share among
 * its siblings, not its count against the whole chart. The visible children of a node are its nearest descendants that
 * get a cell: a node without a level is looked through, and its children count as children of the node. They are
 * sorted, grouped and sized as one list, so that under every cell the order and the group are those of the cells that
 * are drawn. A group starts at the first level of the children of its parent and covers every level up to the last
 * level of the view.
 *
 * An expanded group shows its members below the cell of its parent in the data, at the level of that parent, which
 * covers the whole extent. Units between the two are drawn as bridges, as in the view the group came from.
 */
export default class IcicleLayout {
    private readonly groups: WeakMap<DataNode, IcicleGroup> = new WeakMap();
    private readonly units: WeakMap<DataNode, IcicleUnit> = new WeakMap();

    /**
     * A key per node, independent of its id: ids can repeat in the data.
     */
    private readonly keys: WeakMap<DataNode, string> = new WeakMap();
    private nextKey: number = 0;

    constructor(private readonly options: IcicleLayoutOptions) {}

    private keyOf(node: DataNode): string {
        let key = this.keys.get(node);
        if (key === undefined) {
            key = `n${this.nextKey++}`;
            this.keys.set(node, key);
        }
        return key;
    }

    /**
     * The group a node was made for by this layout, if any.
     */
    public groupOf(node: DataNode): IcicleGroup | undefined {
        return this.groups.get(node);
    }

    /**
     * The unit a node was made for by this layout, if any.
     */
    public unitOf(node: DataNode): IcicleUnit | undefined {
        return this.units.get(node);
    }

    /**
     * The parent in the data of a node the layout made (a group or a unit): the first ancestor that is a node of the
     * data. Undefined for a node of the data.
     */
    public dataParentOf(node: DataNode): DataNode | undefined {
        let parent: DataNode | undefined = this.groups.get(node)?.parent ?? this.units.get(node)?.parent;
        while (parent && (this.groups.has(parent) || this.units.has(parent))) {
            parent = this.groups.get(parent)?.parent ?? this.units.get(parent)!.parent;
        }
        return parent;
    }

    /**
     * The key of the cell of a node: the key of a group or unit, or one made for a node of the data.
     */
    private cellKeyOf(node: DataNode): string {
        return this.groups.get(node)?.key ?? this.units.get(node)?.key ?? this.keyOf(node);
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
     * @param root The node that fills the view. This can be a group node made by an earlier call: then the view shows
     *  its members (see `expansionCells`).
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
            const unit = this.units.get(node);
            // An expanded group gets a cell of its own only when its parent has none.
            const level = group && isRoot ? (parent ? null : group.level - 1) : this.levelOfNode(node);
            let cell: IcicleCell | null = null;

            if (level !== null) {
                cell = {
                    key: this.cellKeyOf(node),
                    kind: group ? "other" : unit ? "bridge" : "node",
                    node,
                    part: null,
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
                        key: `${this.cellKeyOf(node)}/other`,
                        level,
                        parent: node,
                        members: division.grouped
                    });
                    visit(groupNode, position, position + division.groupSize, owner,
                        division.groupSize / (count * division.unit));
                }
            }
        };

        const above = this.groups.has(root) ? this.expansionCells(root, cells, next) : null;
        visit(root, 0, 1, above, 1);
        return { root, cells, next };
    }

    /**
     * Adds the cells above the members of an expanded group: the cell of the parent of the group in the data, at its
     * own level, followed by a bridge for every unit between that parent and the group. All cover the whole extent.
     * Returns the cell the members go below, or null (and adds nothing) when that parent has no level: then the group
     * is the root cell itself, one level before its members.
     */
    private expansionCells(
        group: DataNode,
        cells: IcicleCell[],
        next: Map<IcicleCell, number | null>
    ): IcicleCell | null {
        const units: DataNode[] = [];
        let parent = this.groups.get(group)!.parent;
        while (this.groups.has(parent) || this.units.has(parent)) {
            if (this.units.has(parent)) {
                units.unshift(parent);
            }
            parent = this.groups.get(parent)?.parent ?? this.units.get(parent)!.parent;
        }
        if (this.levelOfNode(parent) === null) {
            return null;
        }

        let above: IcicleCell | null = null;
        for (const node of [parent, ...units]) {
            const level = this.levelOfNode(node)!;
            const cell: IcicleCell = {
                key: this.cellKeyOf(node),
                kind: node === parent ? "node" : "bridge",
                node,
                part: node === parent ? group : null,
                parent: above,
                startLevel: level,
                endLevel: level,
                from: 0,
                to: 1,
                scale: 1,
                hiddenLevels: false
            };
            cells.push(cell);
            next.set(cell, this.firstLevelBelow(node));
            above = cell;
        }
        return above;
    }

    /**
     * Limits a placement to the levels up to `levelLimit` (and `maxLevels` from the root), and ends every cell at the
     * level before its first descendant or at the last level.
     */
    public view(placement: IciclePlacement, levelLimit: number = Infinity): IcicleView {
        const { root, cells, next } = placement;
        if (cells.length === 0) {
            return { root, rootKey: "", cells: [], levels: [] };
        }

        const rootCell = cells.find(c => c.node === root || c.part === root);
        const firstLevel = rootCell?.startLevel ?? cells.reduce((min, c) => Math.min(min, c.startLevel), Infinity);
        const maxLevel = this.options.maxLevels === undefined ? Infinity : firstLevel + this.options.maxLevels - 1;
        const lastAllowed = Math.min(levelLimit, maxLevel);

        const copies: Map<IcicleCell, IcicleCell> = new Map();
        for (const cell of cells) {
            if (cell.startLevel > lastAllowed) {
                continue;
            }
            const below = next.get(cell) ?? null;
            const end = below === null
                ? cell.startLevel
                : Math.max(cell.startLevel, Math.min(below - 1, lastAllowed));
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
        for (const cell of visible) {
            if (cell.kind === "other" && cell.node !== root) {
                cell.endLevel = lastLevel;
            }
        }

        return { root, rootKey: rootCell ? copies.get(rootCell)!.key : "", cells: visible, levels };
    }

    /**
     * Decides which visible children of a node keep a cell of their own ("named") and which are grouped, and the extent
     * each gets. The children that start after the first child column count as one child: their unit (see
     * `childrenWithUnit`). This is the only place where group membership is decided. Shares are taken of the count of
     * the node (or of the sum of its visible children, when that is larger); extents divide the extent of the node over
     * the visible children only, so they fill it.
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
        const children = this.childrenWithUnit(node).sort(this.options.compare);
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
            const tiny = new Set(named.slice(1).filter(n => n.count * unit < minExtent));
            if (tiny.size > 0 && grouped.length + tiny.size >= 2) {
                const inGroup = new Set(grouped);
                grouped = children.filter(n => inGroup.has(n) || tiny.has(n));
                named = named.filter(n => !tiny.has(n));
            }
            return proportional(named, grouped);
        }

        if (named.every(n => n.count * unit >= min - 1e-12)) {
            return proportional(named, grouped);
        }

        // Which children are below the minimum is decided by size, whatever the order they are drawn in. They are
        // enlarged largest first; the first child in drawing order never joins the group (when it is not enlarged, it
        // stays to scale), and named children at or above the minimum always stay to scale.
        const first = named[0];
        const candidates = named.filter(n => n.count * unit < min - 1e-12)
            .map((n, i) => ({ n, i }))
            .sort((a, b) => b.n.count - a.n.count || a.i - b.i)
            .map(c => c.n);
        const firstAt = candidates.indexOf(first);

        // cost[j]: what enlarging the first j candidates takes. after[j]: the extent of the other candidates that can
        // join the group (all but the first child).
        const cost: number[] = [0];
        candidates.forEach((n, j) => cost.push(cost[j] + min - n.count * unit));
        const after: number[] = new Array(candidates.length + 1).fill(0);
        for (let j = candidates.length - 1; j >= 0; j--) {
            after[j] = after[j + 1] + (j === firstAt ? 0 : candidates[j].count * unit);
        }

        for (let j = candidates.length; j >= 0; j--) {
            const othersCount = candidates.length - j - (firstAt >= j ? 1 : 0);
            const toGroup = grouped.length > 0 || othersCount > 1;
            const groupSize = scaled(grouped) + (toGroup ? after[j] : 0);
            const hasGroup = grouped.length > 0 || (toGroup && othersCount > 0);
            const fromGroup = hasGroup ? Math.max(0, groupSize - min) : 0;

            if (cost[j] <= fromGroup + 1e-12) {
                const enlarged = new Set(candidates.slice(0, j));
                // Without a group, the candidates that are not enlarged stay to scale.
                const moved = toGroup ? new Set(candidates.slice(j).filter(n => n !== first)) : new Set<DataNode>();
                const keep = named.filter(n => !moved.has(n));
                const inGroup = new Set(grouped);
                return {
                    unit,
                    named: keep,
                    sizes: keep.map(n => enlarged.has(n) ? min : n.count * unit),
                    grouped: toGroup ? children.filter(n => moved.has(n) || inGroup.has(n)) : grouped,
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

    /**
     * The visible children of a node, where the ones that start after the first child column are replaced by one unit
     * in that column. The unit is a node made by the layout: no name, id -1, the members as children and their total as
     * count, so that `sortNodes` compares it with its siblings by that total. Its members are divided the same way when
     * the unit is laid out, so children that skip two levels form a unit within the unit.
     */
    public childrenWithUnit(node: DataNode): DataNode[] {
        const children = this.visibleChildren(node);
        const first = children.reduce((min, c) => Math.min(min, this.levelOfNode(c)!), Infinity);
        const later = children.filter(c => this.levelOfNode(c)! > first);
        if (later.length === 0) {
            return children;
        }

        const unit = new DataNode(-1, "", later, sum(later), 0, {});
        this.units.set(unit, { key: `${this.cellKeyOf(node)}/unit`, level: first, parent: node, members: later });
        const inUnit = new Set(later);
        return children.filter(c => !inUnit.has(c)).concat(unit);
    }

    private levelOfNode(node: DataNode): number | null {
        return this.groups.get(node)?.level ?? this.units.get(node)?.level ?? this.options.levelOf(node);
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
