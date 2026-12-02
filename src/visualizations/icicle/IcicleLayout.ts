import DataNode from "./../../DataNode";

/**
 * What a cell stands for: a node of the data, a group of small children of one parent ("other"), or a unit of the
 * children of one parent that skip a level ("unit": a gap, or a bridge in the color of the parent; see
 * `IcicleSkippedLevels`).
 */
export type IcicleCellKind = "node" | "other" | "unit";

/**
 * What the levels show that a node skips: "empty" leaves them empty, and a cell ends at its own level; "bridge" draws
 * a unit as a bridge in the color of its parent, and a node whose children all skip levels covers those levels.
 */
export type IcicleSkippedLevels = "empty" | "bridge";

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
    expandedGroup: DataNode | null;

    /**
     * The cell of the nearest ancestor that has a cell in the same view. The members of a unit have the unit as their
     * parent cell, and the unit has the parent of the unit.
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
     * True for a node in the last level of the view that has descendants in later levels, and for a node whose unit
     * is cut off.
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
 * A node made by the layout: a group of small children ("other") or a unit of the children of a parent that start
 * after its first child column. Its children are the nodes it holds, its count their total, its id -1. A unit has no
 * name; a group has `otherLabel` as name.
 */
export interface IcicleMadeNode {
    kind: "other" | "unit";
    key: string;
    level: number;

    /**
     * The node whose children it holds: a node of the data, a unit or a group.
     */
    parent: DataNode;

    /**
     * The node whose view zooming out of the expanded group goes to: the nearest node above it in the layout that is
     * not a unit. For a unit, its parent.
     */
    zoomOutTo: DataNode;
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
    skippedLevels: IcicleSkippedLevels;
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
 * Below this, a difference between two extents is rounding.
 */
const EPSILON = 1e-12;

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
 * Children that start after the first level of their siblings form a unit, which is sorted and grouped as one child.
 * The unit has a cell from that first level up to its members, in both modes of `skippedLevels`: with "bridge" it is
 * drawn, and a node covers the levels up to its first descendant; with "empty" it is a gap, and a node ends at its own
 * level. The levels of the view are the same in both modes.
 *
 * An expanded group shows its members below the cell of its parent in the data, at the level of that parent, which
 * covers the whole extent. Units between the two are drawn, as in the view the group came from.
 */
export default class IcicleLayout {
    private readonly made: WeakMap<DataNode, IcicleMadeNode> = new WeakMap();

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
    public groupOf(node: DataNode): IcicleMadeNode | undefined {
        const made = this.made.get(node);
        return made?.kind === "other" ? made : undefined;
    }

    /**
     * The unit a node was made for by this layout, if any.
     */
    public unitOf(node: DataNode): IcicleMadeNode | undefined {
        const made = this.made.get(node);
        return made?.kind === "unit" ? made : undefined;
    }

    /**
     * The parent in the data of a node the layout made (a group or a unit): the first ancestor that is a node of the
     * data. Undefined for a node of the data.
     */
    public dataParentOf(node: DataNode): DataNode | undefined {
        let parent = this.made.get(node)?.parent;
        while (parent && this.made.has(parent)) {
            parent = this.made.get(parent)!.parent;
        }
        return parent;
    }

    /**
     * The nodes of the data a node holds: its children, with every unit replaced by its members.
     */
    public dataMembersOf(node: DataNode): DataNode[] {
        return node.children.flatMap(c => this.unitOf(c) ? this.dataMembersOf(c) : [c]);
    }

    /**
     * The key of the cell of a node: the key of a group or unit, or one made for a node of the data.
     */
    private cellKeyOf(node: DataNode): string {
        return this.made.get(node)?.key ?? this.keyOf(node);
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
        const add = (cell: IcicleCell) => {
            cells.push(cell);
            next.set(cell, this.firstLevelBelow(cell.node));
            return cell;
        };

        // `context` is the nearest node above that is not a unit: where zooming out of a group made below goes.
        const visit = (node: DataNode, from: number, to: number, parent: IcicleCell | null, scale: number,
            context: DataNode) => {
            if (to - from <= 0) {
                return;
            }

            const isRoot = node === root;
            const made = this.made.get(node);
            // An expanded group has no cell of its own.
            const level = isRoot && made?.kind === "other" ? null : this.levelOfNode(node);
            const cell = level === null ? null : add(this.makeCell(node, level, parent, from, to, scale));

            // A group that is not the root covers the nodes it holds.
            if (!isRoot && (made?.kind === "other" || to - from < minExtent)) {
                return;
            }

            const owner = cell ?? parent;
            const inner = made?.kind === "unit" ? context : node;
            const division = this.divide(node, to - from, minExtent, minNodeExtent);
            let position = from;

            division.named.forEach((child: DataNode, i: number) => {
                const size = division.sizes[i];
                visit(child, position, position + size, owner, size / (child.count * division.unit), inner);
                position += size;
            });

            const groupLevel = division.grouped.length > 0 ? this.firstLevelBelow(node) : null;
            if (groupLevel !== null) {
                const count = sum(division.grouped);
                const groupNode = new DataNode(-1, this.options.otherLabel, division.grouped, count, 0, {});
                this.made.set(groupNode, {
                    kind: "other",
                    key: `${this.cellKeyOf(node)}/other`,
                    level: groupLevel,
                    parent: node,
                    zoomOutTo: inner
                });
                visit(groupNode, position, position + division.groupSize, owner,
                    division.groupSize / (count * division.unit), inner);
            }
        };

        const above = this.groupOf(root) ? this.expansionCells(root, add) : null;
        visit(root, 0, 1, above, 1, root);
        return { root, cells, next };
    }

    private makeCell(
        node: DataNode,
        level: number,
        parent: IcicleCell | null,
        from: number,
        to: number,
        scale: number,
        expandedGroup: DataNode | null = null
    ): IcicleCell {
        return {
            key: this.cellKeyOf(node),
            kind: this.made.get(node)?.kind ?? "node",
            node,
            expandedGroup,
            parent,
            startLevel: level,
            endLevel: level,
            from,
            to,
            scale,
            hiddenLevels: false
        };
    }

    /**
     * Adds the cells above the members of an expanded group: the cell of the parent of the group in the data, at its
     * own level, followed by a cell for every unit between that parent and the group. All cover the whole extent.
     * Returns the cell the members go below, or null (and adds nothing) when that parent has no level: then the
     * members fill the view without a root cell.
     */
    private expansionCells(group: DataNode, add: (cell: IcicleCell) => IcicleCell): IcicleCell | null {
        const units: DataNode[] = [];
        let parent = this.made.get(group)!.parent;
        while (this.made.has(parent)) {
            if (this.unitOf(parent)) {
                units.unshift(parent);
            }
            parent = this.made.get(parent)!.parent;
        }
        if (this.levelOfNode(parent) === null) {
            return null;
        }

        let above = add(this.makeCell(parent, this.levelOfNode(parent)!, null, 0, 1, 1, group));
        for (const unit of units) {
            above = add(this.makeCell(unit, this.levelOfNode(unit)!, above, 0, 1, 1));
        }
        return above;
    }

    /**
     * Limits a placement to the levels up to `levelLimit` (and `maxLevels` from the root), and ends every cell at the
     * level before its first descendant or at the last level; with `skippedLevels` "empty", a node ends at its own
     * level. The levels always reach the members of the units of the root cell (within `maxLevels`), so that those
     * members can be reached. A node whose unit is cut off has hidden levels.
     */
    public view(placement: IciclePlacement, levelLimit: number = Infinity): IcicleView {
        const { root, cells, next } = placement;
        if (cells.length === 0) {
            return { root, rootKey: "", cells: [], levels: [] };
        }

        const rootCell = cells.find(c => c.node === root || c.expandedGroup === root);
        const firstLevel = rootCell?.startLevel ?? cells.reduce((min, c) => Math.min(min, c.startLevel), Infinity);
        const maxLevel = this.options.maxLevels === undefined ? Infinity : firstLevel + this.options.maxLevels - 1;
        const reach = cells.filter(c => c.kind === "unit" && rootCell && ownerOf(c) === rootCell)
            .reduce((max, c) => Math.max(max, next.get(c) ?? -Infinity), -Infinity);
        const lastAllowed = Math.min(Math.max(levelLimit, reach), maxLevel);

        const copies: Map<IcicleCell, IcicleCell> = new Map();
        for (const cell of cells) {
            if (cell.startLevel > lastAllowed) {
                continue;
            }
            const below = next.get(cell) ?? null;
            const cut = below !== null && below > lastAllowed;
            const copy = {
                ...cell,
                parent: cell.parent ? copies.get(cell.parent) ?? null : null,
                endLevel: below === null
                    ? cell.startLevel
                    : Math.max(cell.startLevel, Math.min(below - 1, lastAllowed)),
                hiddenLevels: cell.kind === "node" && cut
            };
            copies.set(cell, copy);
            const owner = cell.kind === "unit" && cut ? ownerOf(copy) : null;
            if (owner?.kind === "node") {
                owner.hiddenLevels = true;
            }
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
            if (cell.kind === "other") {
                cell.endLevel = lastLevel;
            } else if (cell.kind === "node" && this.options.skippedLevels === "empty") {
                cell.endLevel = cell.startLevel;
            }
        }

        return { root, rootKey: rootCell ? copies.get(rootCell)!.key : "", cells: visible, levels };
    }

    /**
     * Decides which visible children of a node keep a cell of their own ("named") and which are grouped, and the extent
     * each gets. The children that start after the first child column count as one child: their unit (see
     * `childrenWithUnit`). This is the only place where group membership is decided. Shares are taken of the count of
     * the node (or of the sum of its visible children, when that is larger); extents divide the extent of the node over
     * the visible children only, so they fill it. Without grouping, every child stays to scale.
     *
     * - A child goes into the group when its share of the count of the node is below `groupMinShare` or when
     *   `groupMaxChildren` children come before it. No group of one node is formed, and no group of every node: then
     *   the first `groupMaxChildren` nodes (at least one) keep their cell, or all of them without a maximum.
     * - Named children smaller than the minimum (`minNodeExtent`, at least `minExtent`; without it, `minExtent`) are
     *   enlarged to it, largest first, as far as the group can pay for that while it keeps the minimum itself (see
     *   `enlarge`); without `minNodeExtent` none are. The rest join the group, but the first child never does.
     */
    public divide(node: DataNode, extent: number, minExtent: number = 0, minNodeExtent: number = 0) {
        const children = this.childrenWithUnit(node).sort(this.options.compare);
        const unit = extent / (sum(children) || 1);
        const proportional = (named: DataNode[], grouped: DataNode[]) => ({
            unit,
            named,
            sizes: named.map(n => n.count * unit),
            grouped,
            groupSize: sum(grouped) * unit
        });

        if (!this.options.enableGrouping) {
            return proportional(children, []);
        }

        const { named, grouped } = this.groupByCount(children, Math.max(node.count, sum(children)));
        const canEnlarge = minNodeExtent > 0;
        const min = canEnlarge ? Math.max(minNodeExtent, minExtent) : minExtent;
        if (named.every(n => n.count * unit >= min - EPSILON)) {
            return proportional(named, grouped);
        }
        return this.enlarge(children, named, grouped, unit, min, canEnlarge) ?? proportional(named, grouped);
    }

    /**
     * Enlarges the named children below the minimum that the group can pay for and moves the others to the group (see
     * `divide`). Which children are below the minimum is decided by size, whatever the order they are drawn in; the
     * first child in drawing order never joins the group (when it is not enlarged, it stays to scale), and named
     * children at or above the minimum always stay to scale. Null when no choice fits.
     */
    private enlarge(
        children: DataNode[],
        named: DataNode[],
        grouped: DataNode[],
        unit: number,
        min: number,
        canEnlarge: boolean
    ) {
        const first = named[0];
        const candidates = named.filter(n => n.count * unit < min - EPSILON)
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

        for (let j = canEnlarge ? candidates.length : 0; j >= 0; j--) {
            const othersCount = candidates.length - j - (firstAt >= j ? 1 : 0);
            const toGroup = grouped.length > 0 || othersCount > 1;
            const groupSize = sum(grouped) * unit + (toGroup ? after[j] : 0);
            const hasGroup = grouped.length > 0 || (toGroup && othersCount > 0);
            const fromGroup = hasGroup ? Math.max(0, groupSize - min) : 0;

            if (cost[j] <= fromGroup + EPSILON) {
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
        return null;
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
        return node.children.flatMap(c => this.levelOfNode(c) !== null ? [c] : this.visibleChildren(c));
    }

    /**
     * The visible children of a node, where the ones that start after the first child column are replaced by one unit
     * in that column. The unit is sorted with its siblings by its total (see `IcicleMadeNode`). Its members are divided
     * the same way when the unit is laid out, so children that skip two levels form a unit within the unit.
     */
    public childrenWithUnit(node: DataNode): DataNode[] {
        const children = this.visibleChildren(node);
        const first = children.reduce((min, c) => Math.min(min, this.levelOfNode(c)!), Infinity);
        const later = children.filter(c => this.levelOfNode(c)! > first);
        if (later.length === 0) {
            return children;
        }

        const unit = new DataNode(-1, "", later, sum(later), 0, {});
        this.made.set(unit, { kind: "unit", key: `${this.cellKeyOf(node)}/unit`, level: first, parent: node,
            zoomOutTo: node });
        const inUnit = new Set(later);
        return children.filter(c => !inUnit.has(c)).concat(unit);
    }

    private levelOfNode(node: DataNode): number | null {
        return this.made.get(node)?.level ?? this.options.levelOf(node);
    }

    /**
     * The lowest level at which a descendant of the node gets a cell.
     */
    private firstLevelBelow(node: DataNode): number | null {
        const first = this.visibleChildren(node).reduce((min, c) => Math.min(min, this.levelOfNode(c)!), Infinity);
        return first === Infinity ? null : first;
    }
}

/**
 * The cell a unit belongs to: the nearest cell above it that is not a unit.
 */
function ownerOf(cell: IcicleCell): IcicleCell | null {
    let current = cell.parent;
    while (current && current.kind === "unit") {
        current = current.parent;
    }
    return current;
}

function sum(nodes: DataNode[]): number {
    return nodes.reduce((total: number, n: DataNode) => total + n.count, 0);
}
