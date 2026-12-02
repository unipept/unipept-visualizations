import { HierarchyNode } from "d3";
import Settings, { VisualizationPadding } from "./../../Settings";
import DataNode from "./../../DataNode";
import ColorPalette from "./../../color/ColorPalette";
import { IcicleSkippedLevels } from "./IcicleLayout";

export type IcicleOrientation = "horizontal" | "vertical";

/**
 * "off" keeps `width` and `height`; "width" follows the content width of the element; "size" follows its content box,
 * which then needs a height that does not depend on its content.
 */
export type IcicleAutoResize = "off" | "width" | "size";

/**
 * What the icicle passes besides the node to the functions about a cell: `getColor`, `getLabel`,
 * `getSecondaryLabel`, the tooltip functions, `clickCallback`, `rerootCallback` and the mouse functions. `getLevel`,
 * `sortNodes` and `visibleLevelsCallback` do not get it.
 */
export interface IcicleCellInfo {
    /**
     * "other" for a group of merged children. Its node is made by the icicle: the name is `otherLabel`, the count is
     * the total of the group and the id is -1. Its children are the nodes in the group, where a unit (see `getLevel`)
     * is one child; `grouped` lists the nodes of the data.
     */
    kind: "node" | "other";

    /**
     * The nodes of the data in a group, or in the expanded group of the root cell (see `expandedGroup`); empty for
     * any other node.
     */
    grouped: DataNode[];

    /**
     * The parent in the data (for a group, the parent of its nodes), or null for the root of the data.
     */
    parent: DataNode | null;

    /**
     * The position of the top-level ancestor among the sorted children of the root of the data, -1 for the root.
     */
    branch: number;

    /**
     * The depth in the data (for a group, the depth of its first node).
     */
    depth: number;

    /**
     * True for a node in the last level shown that has descendants in later levels, and for a node whose unit is cut
     * off.
     */
    hiddenLevels: boolean;

    /**
     * True for a group that is drawn smaller than its share, to make room for `minNodeSize`.
     */
    notToScale: boolean;

    /**
     * For the root cell of an expanded group: the group (as for a cell of kind "other"). The cell stands for the parent
     * of the group in the data and shows only the nodes in the group below it. Null for every other cell.
     */
    expandedGroup: DataNode | null;
}

export default class IcicleSettings extends Settings {
    /**
     * Classname that's associated to the element that's used to render this icicle in.
     */
    className: string = "icicle";

    /**
     * Direction of the levels: columns from left to right, or rows from top to bottom.
     */
    orientation: IcicleOrientation = "horizontal";

    /**
     * Space (in pixels) between the border of the visualization and the cells.
     */
    padding: VisualizationPadding = { top: 0, right: 0, bottom: 0, left: 0 };

    /**
     * Should the icicle follow the size of the element it renders in? A change is laid out once per animation frame,
     * without animation, keeping the current root. Without `ResizeObserver` the icicle keeps its size. The drawing
     * never makes the element wider, so the element can shrink inside a flex or grid layout; to grow, the element
     * needs a width that does not come from its content (not `width: fit-content`).
     */
    autoResize: IcicleAutoResize = "off";

    /**
     * The maximum number of levels shown, counted from the level of the current root. By default all levels.
     */
    levels: number | undefined = undefined;

    /**
     * Least size (in pixels) of a level along the level axis. When not every level fits, only the first levels from
     * the root are shown, at least two, and always up to the members of the units of the root cell (see `getLevel`),
     * even when their levels do not fit; zooming in shows the deeper ones. A chevron marks the cells that have levels
     * below, and the cells whose unit is cut off. 0 shows every level.
     */
    minLevelSize: number = 0;

    /**
     * Returns the level (column or row) of a node; by default its depth. The value is rounded. A node with a negative
     * level or NaN gets no cell and its children take its place; a level that is not above the level of the nearest
     * ancestor with a level becomes that level + 1. Children that start later than their siblings form one unit: the
     * unit is sorted and grouped as one child, with the total of its members, and its members are sorted and grouped
     * inside it. `skippedLevels` sets what the skipped levels show. It gets the d3 hierarchy node (with `depth` and
     * `parent`), so that the same function works for the `getLevel` of the Treemap.
     */
    getLevel: (x: HierarchyNode<DataNode>) => number = (x: HierarchyNode<DataNode>) => x.depth;

    /**
     * Names of the levels, shown as headers; the name of level i is at index i. No names, no headers.
     */
    levelNames: string[] = [];

    /**
     * Should levels at which no shown cell starts be left out?
     */
    hideEmptyLevels: boolean = true;

    /**
     * What the levels that a node skips show (see `getLevel`). "empty": nothing; the background shows, and takes no
     * pointer events, and a cell ends at its own level. "bridge": the unit of the children that start later is drawn in
     * the color of the parent and joined to it (except below a root without a level, which has no cell to join), and a
     * node whose children all skip levels covers the skipped levels.
     */
    skippedLevels: IcicleSkippedLevels = "empty";

    /**
     * Should each column get room in proportion to the longest label in it, instead of an equal share? Horizontal
     * orientation only. A column is never narrower than `minLevelSize` or than its header.
     */
    enableLabelWidths: boolean = false;

    /**
     * Space (in pixels) between neighbouring cells. Thin cells keep at least half their size.
     */
    cellGap: number = 1;

    /**
     * Corner radius (in pixels) of the cells; at most a quarter of the shorter side, 0 below 4 pixels.
     */
    cornerRadius: number = 2;

    /**
     * Nothing is drawn below a cell smaller than this (in pixels along the count axis). With grouping and without
     * `minNodeSize`, children this small join the group of their siblings.
     */
    minCellSize: number = 2;

    /**
     * Least size (in pixels along the count axis) of a child that keeps a cell of its own; 0 keeps every cell to scale.
     * The room comes from the "other" cell of the same parent, which keeps this size itself and gets a zigzag mark
     * when it is drawn smaller than its share. Children that cannot get the minimum join "other"; larger siblings are
     * never made smaller. Needs grouping.
     */
    minNodeSize: number = 0;

    /**
     * Should small children be merged into one "other" cell per parent?
     */
    enableGrouping: boolean = true;

    /**
     * Children below this share of the count of their parent are merged. 0 disables this rule.
     */
    groupMinShare: number = 0.01;

    /**
     * Children after this many siblings are merged. Infinity disables this rule.
     */
    groupMaxChildren: number = Infinity;

    /**
     * Name of the node that stands for a group of merged children.
     */
    otherLabel: string = "other";

    /**
     * Should a click on "other" zoom into it, showing the nodes it holds?
     */
    enableExpandOther: boolean = true;

    /**
     * Comparator that decides the order of siblings; by default the largest count comes first.
     */
    sortNodes: (a: DataNode, b: DataNode) => number = (a: DataNode, b: DataNode) => b.count - a.count;

    /**
     * Colors of the branches: each child of the root of the data starts a branch with the next color. Cells get
     * lighter with depth.
     */
    colorPalette: string[] = ColorPalette.FIXED_COLORS.filter((_c: string, i: number) => i % 2 === 0);

    /**
     * Returns the fill color of a cell; by default the color the icicle chose. The text color follows from it.
     */
    getColor: (node: DataNode, color: string, info: IcicleCellInfo) => string =
        (_node: DataNode, color: string) => color;

    /**
     * Font family of the labels and headers.
     */
    font: string = "Roboto, 'Helvetica Neue', Helvetica, Arial, sans-serif";

    /**
     * Font size (in pixels) of the labels. The second label line and the headers are a little smaller.
     */
    fontSize: number = 12;

    /**
     * Space (in pixels) between the border of a cell or header and its text.
     */
    labelPadding: number = 6;

    /**
     * How long should a zoom animation take (in milliseconds)?
     */
    animationDuration: number = 500;

    /**
     * Should a click (or Enter or Space) on a cell make it the root? A click on the root, a right click, Escape and
     * Backspace zoom out. A right click then never opens the context menu of the browser, also when there is nothing to
     * zoom out to. Without zooming, the browser shows its context menu.
     */
    enableRerootOnClick: boolean = true;

    /**
     * Callback that's called with the root at construction and on every zoom (also by `reroot`, unless it is told
     * not to), but not by `reset`. For an expanded group, the root is the group.
     */
    rerootCallback: (node: DataNode, info: IcicleCellInfo) => void = () => {};

    /**
     * Callback that's called whenever the user clicks on a cell, before the visualization zooms. Like the other
     * functions, it gets the node the cell stands for: for the root cell of an expanded group, the parent of the group,
     * with the group in `info.expandedGroup`.
     */
    clickCallback: (node: DataNode, info: IcicleCellInfo) => void = () => {};

    /**
     * Callback that's called after every render with the levels shown and all levels of the view (see
     * `minLevelSize`), for example to show "levels 1-4 of 8".
     */
    visibleLevelsCallback: (visible: number[], all: number[]) => void = () => {};

    /**
     * This function is called when the user's pointer starts to move over a cell.
     */
    mouseIn: (d: DataNode, mousePosition: {x: number, y: number}, info: IcicleCellInfo) => void = () => {};

    /**
     * This function is called when the user's pointer that was already over a cell moves.
     */
    mouseMove: (d: DataNode, mousePosition: {x: number, y: number}, info: IcicleCellInfo) => void = () => {};

    /**
     * This function is called when the user's pointer moves out of a cell.
     */
    mouseOut: (d: DataNode, info: IcicleCellInfo) => void = () => {};

    /**
     * Returns the html to use as tooltip for the node under the mouse cursor, in the `font` of the settings.
     */
    getTooltip: (value: DataNode, info: IcicleCellInfo) => string = (value: DataNode, info: IcicleCellInfo) => {
        return `
            <style>
                .unipept-tooltip {
                    padding: 10px;
                    border-radius: 5px;
                    background: rgba(0, 0, 0, 0.8);
                    color: #fff;
                }

                .unipept-tooltip div, .unipept-tooltip a {
                    font-family: ${this.font};
                }

                .unipept-tooltip div {
                    font-weight: bold;
                }
            </style>
            <div class="unipept-tooltip">
                <div>
                    ${this.getTooltipTitle(value, info)}
                </div>
                <a>
                    ${this.getTooltipText(value, info)}
                </a>
            </div>
        `
    };

    /**
     * Returns the title of the tooltip.
     */
    getTooltipTitle: (value: DataNode, info: IcicleCellInfo) => string = (value: DataNode) => value.name;

    /**
     * Returns the body of the tooltip: the count, how many nodes a group holds and whether it is to scale, the part of
     * the count that is in no child, and whether there are more levels below. For the root cell of an expanded group:
     * the name of the group, how many nodes it holds and its count.
     */
    getTooltipText: (x: DataNode, info: IcicleCellInfo) => string = (x: DataNode, info: IcicleCellInfo) => {
        const group = info.expandedGroup;
        if (group) {
            return `${group.name}: ${this.formatNodeCount(info.grouped.length)}, ${this.formatCount(group.count)}`;
        }
        if (info.kind === "other") {
            const scale = info.notToScale ? ", not to scale" : "";
            return `${this.formatNodeCount(info.grouped.length)}, ${this.formatCount(x.count)}${scale}`;
        }
        const inChildren = x.children.reduce((total: number, c: DataNode) => total + c.count, 0);
        const outside = x.children.length > 0 && x.count > inChildren ? `, ${x.count - inChildren} not in a child` : "";
        const more = info.hiddenLevels ? `, more ${this.levelsName} below` : "";
        return `${this.formatCount(x.count)}${outside}${more}`;
    };

    /**
     * Returns a count with its unit, as the default tooltip text writes it.
     */
    formatCount: (count: number) => string = (count: number) => `${count} hits`;

    /**
     * Returns the number of nodes in a group with its unit, as the default tooltip text and the description of a cell
     * for assistive technology write it.
     */
    formatNodeCount: (count: number) => string = (count: number) => `${count} nodes`;

    /**
     * Name of the levels in "more levels below", in the default tooltip text and the description of a cell for
     * assistive technology.
     */
    levelsName: string = "levels";

    /**
     * Returns the first line of text of a cell.
     */
    getLabel: (x: DataNode, info: IcicleCellInfo) => string = (x: DataNode) => x.name;

    /**
     * Returns the second line of text of a cell, shown when the cell has room for it. "" shows no second line. By
     * default the count; for the root cell of an expanded group, "<count of the group> of <count of the node>".
     */
    getSecondaryLabel: (x: DataNode, info: IcicleCellInfo) => string = (x: DataNode, info: IcicleCellInfo) => {
        const count = x.count.toLocaleString("en-US");
        return info.expandedGroup ? `${info.expandedGroup.count.toLocaleString("en-US")} of ${count}` : count;
    };
}
