import { HierarchyNode } from "d3";
import Settings, { VisualizationPadding } from "./../../Settings";
import DataNode from "./../../DataNode";
import ColorPalette from "./../../color/ColorPalette";

export type IcicleOrientation = "horizontal" | "vertical";

/**
 * How an icicle follows the size of the element it renders in.
 *
 * - "off": the icicle keeps `width` and `height`, and only changes size through `resize`.
 * - "width": the width follows the content width of the element; the height stays `height`.
 * - "size": the width and the height follow the content box of the element. The element needs a height that does not
 *   depend on its content (a fixed or flex height, for example): the icicle never grows the element itself.
 */
export type IcicleAutoResize = "off" | "width" | "size";

/**
 * What a tooltip function knows about the cell of a node, besides the node itself.
 */
export interface IcicleCellInfo {
    /**
     * True when the cell is in the last level shown and has descendants in levels after it.
     */
    hiddenLevels: boolean;
}

export default class IcicleSettings extends Settings {
    /**
     * Classname that's associated to the element that's used to render this icicle in.
     */
    className: string = "icicle";

    /**
     * Should the icicle follow the size of the element it renders in? See `IcicleAutoResize`. A size change is laid
     * out at most once per animation frame, without animation, and keeps the current root. Browsers without
     * `ResizeObserver` keep `width` and `height`. Call `destroy()` to stop following the element.
     */
    autoResize: IcicleAutoResize = "off";

    /**
     * Minimum size (in pixels, along the level axis) of a level. 0 shows every level, however narrow.
     *
     * When the room cannot give every level of the view this size, only the first levels from the root are shown,
     * as many as fit (and at least two, when there are two). The minimum is a floor for the size of each column: a
     * level fits when the floors of all shown levels (or the room their headers need, when that is more) fit
     * together. The shown columns get at least their floor, and share what is left by `levelWeights`. The deeper levels show when a cell is zoomed into, since the shown levels
     * always start at the level of the root. Cells that cover more levels end at the last level shown, and nodes in the
     * last level shown with descendants after it get a marker (see `enableLevelMarkers`).
     */
    minLevelSize: number = 0;

    /**
     * Should a node in the last level shown that has descendants in levels after it get a marker? The marker is a
     * small chevron at the far edge of the cell, pointing towards the hidden levels: on the right of the label line in
     * the horizontal orientation, at the bottom in the vertical one. The aria label and the default tooltip of the
     * cell say that it has more levels.
     */
    enableLevelMarkers: boolean = true;

    /**
     * Color of the marker of a node with hidden levels. null uses the text color of the cell.
     */
    levelMarkerColor: string | null = null;

    /**
     * Direction in which the levels follow each other. "horizontal" puts the levels in columns from left to right,
     * "vertical" puts them in rows from top to bottom.
     */
    orientation: IcicleOrientation = "horizontal";

    /**
     * Space (in pixels) between the border of the visualization and the cells.
     */
    padding: VisualizationPadding = {
        top: 0,
        right: 0,
        bottom: 0,
        left: 0
    };

    /**
     * The maximum number of levels that are shown, counted from the level of the current root. By default all levels
     * are shown.
     */
    levels: number | undefined = undefined;

    /**
     * Function that returns the level of a node, which decides the column (or row) the node is drawn in. Is called
     * once for every node, with the node in the complete hierarchy as parameter. By default the depth of the node is
     * used.
     *
     * A node for which this function returns a negative number or NaN does not get a cell. Its children are drawn in
     * its place. A level that is not larger than the level of an ancestor is moved to the first level after that
     * ancestor. When the hierarchy skips levels below a node, the cell of that node covers the skipped levels.
     *
     * @param x Node for which the level should be computed.
     * @return The level that's associated with the given node.
     */
    getLevel: (x: HierarchyNode<DataNode>) => number = (x: HierarchyNode<DataNode>) => x.depth;

    /**
     * Names of the levels, used in the level headers. The name of level i is at index i.
     */
    levelNames: string[] = [];

    /**
     * Should a header with the name of each level be shown? Headers are only drawn when at least one of the visible
     * levels has a name.
     */
    enableLevelHeaders: boolean = true;

    /**
     * Size (in pixels) of the band that holds the level headers: its height in the horizontal orientation, its width
     * in the vertical orientation. Each header sits on a tab of this size that lines up with its column (or row).
     */
    headerSize: number = 24;

    /**
     * Font size (in pixels) of the level headers.
     */
    headerFontSize: number = 11;

    /**
     * Font weight of the level headers.
     */
    headerFontWeight: number = 600;

    /**
     * Text color of the level headers.
     */
    headerColor: string = "#2f2f3a";

    /**
     * Fill color of the tab behind each level header. null draws no tab.
     */
    headerBackground: string | null = "#e9e9ef";

    /**
     * Should the level headers be shown in capitals? When a header of the view does not fit in full in capitals, all
     * headers of the view are shown in their own case.
     */
    headerUppercase: boolean = true;

    /**
     * Should levels at which no visible cell starts be left out? A cell that covers such a level then covers less
     * room.
     */
    hideEmptyLevels: boolean = true;

    /**
     * How the room along the level axis is divided over the levels. "equal" gives each level the same size. "labels"
     * sizes each column after the longest label in it (horizontal orientation only). A function returns the relative
     * size of a given level. A column is never narrower than `minLevelSize`, nor, while headers are shown in the
     * horizontal orientation, than its header needs, as long as those minimums fit together.
     */
    levelWeights: "equal" | "labels" | ((level: number) => number) = "equal";

    /**
     * Space (in pixels) between two neighbouring cells. A cell gives up at most a quarter of its size on either side,
     * so a cell thinner than twice the gap is drawn at half its size, with a smaller gap.
     */
    cellGap: number = 1;

    /**
     * Corner radius (in pixels) of the cells. The radius of a cell is at most a quarter of its shorter side, and 0
     * when that side is shorter than 4 pixels, so that thin cells stay plain rectangles.
     */
    cornerRadius: number = 2;

    /**
     * Nothing is drawn below a cell that is smaller than this (in pixels, along the count axis). The cell itself is
     * drawn, however thin, so that its parent stays filled. With grouping enabled and `minNodeSize` at 0, children
     * this small join the group of their siblings instead.
     */
    minCellSize: number = 2;

    /**
     * Minimum size (in pixels, along the count axis) of a child that keeps a cell of its own. 0 draws every cell to
     * scale.
     *
     * The minimum is applied per parent, and only to parents where a named child would be smaller than it; elsewhere
     * every cell stays to scale. Named children at or above the minimum, and the first child, always stay to scale.
     * The room to bring a smaller named child up to the minimum is taken from the group of merged children ("other"),
     * which keeps at least the minimum itself, and, with `enableSelfCells`, from the "self" cell of the parent. As
     * many smaller children get the minimum as that room allows, largest first. With grouping enabled, the ones that
     * do not get it join the group, which then has more room to give. Without grouping there is no group to take room
     * from, so only a "self" cell can pay; the children that do not get the minimum stay to scale, as
     * thin as their counts make them. The extents of the children always add up to the extent of the parent.
     *
     * Everything below a child is laid out within the extent the child gets, so the rule repeats at every level, in
     * every view and inside an expanded group, and cells animate between their old and new sizes.
     *
     * Order of the rules: `groupMinShare` and `groupMaxChildren` first decide which children are named; this minimum
     * then decides their size and may move more of them into the group. While this minimum is above 0, children are
     * not merged into the group for being smaller than `minCellSize`. Counts in labels and tooltips are always the
     * real counts. A group that is drawn smaller than its share gets a mark (see `enableScaleMarks`), and each layout
     * cell reports its `scale`: its extent divided by the extent its count would give it.
     */
    minNodeSize: number = 0;

    /**
     * Should a group of merged children that is drawn smaller than its share (see `minNodeSize`) get a mark? The mark
     * is a short zigzag line, the sign for a broken scale: at the end of the label line in the horizontal orientation,
     * centred at the bottom of the cell in the vertical one. Its tooltip says it is not to scale.
     */
    enableScaleMarks: boolean = true;

    /**
     * Color of the mark on a group that is drawn smaller than its share.
     */
    scaleMarkColor: string = "#6b6b78";

    /**
     * Should the children of a node that are small, or that come after `groupMaxChildren` other children, be merged
     * into one cell?
     */
    enableGrouping: boolean = true;

    /**
     * Children with a count below this share of the count of their parent are merged into one cell. 0 disables this
     * rule.
     */
    groupMinShare: number = 0.01;

    /**
     * The maximum number of children of a node that get a cell of their own. The other children are merged into one
     * cell. Infinity disables this rule.
     */
    groupMaxChildren: number = Infinity;

    /**
     * Name of the node that stands for a group of merged children.
     */
    otherLabel: string = "other";

    /**
     * Should a click on the cell of a group of merged children zoom into the group? The view then has the group as
     * its root and shows the nodes it holds, grouped again where needed. A click on the group in that view, as on any
     * root, makes the parent of the grouped nodes the root.
     */
    enableExpandOther: boolean = true;

    /**
     * Should the part of the count of a node that none of its children account for get a cell? The cell has a
     * hatched fill in the color of the node and covers the levels after the node, up to the last level, after the
     * children of the node. If not, that part takes no room: the children of the node divide its whole extent, and
     * the tooltip of the node gives the count that is in no child.
     */
    enableSelfCells: boolean = false;

    /**
     * Should the levels a hierarchy skips between a node and one of its children be filled in the color of the node,
     * over the band of that child? If not, they are left empty. Only levels that are shown are filled: a child after
     * the last level shown (see `minLevelSize`) has no cell, and so no bridge to it either.
     */
    enableBridgeCells: boolean = true;

    /**
     * Comparator that decides the order of siblings. By default the node with the largest count comes first.
     *
     * @param a First node to compare.
     * @param b Second node to compare.
     * @return A negative number if a comes first, a positive number if b comes first, 0 otherwise.
     */
    sortNodes: (a: DataNode, b: DataNode) => number = (a: DataNode, b: DataNode) => b.count - a.count;

    /**
     * Colors of the branches. Each child of the root of the data starts a branch with the next color of this list.
     */
    colorPalette: string[] = ColorPalette.FIXED_COLORS.filter((_c: string, i: number) => i % 2 === 0);

    /**
     * How strongly the cells of a branch get lighter with depth. At 1, a child of the root is mixed with 35% white
     * and every next level with 10% more, up to 85%. 0 uses the colors of the palette unchanged.
     */
    colorLightening: number = 1;

    /**
     * Color of the root of the data.
     */
    colorRoot: string = "#d9d9de";

    /**
     * Color of a cell that stands for a group of merged children.
     */
    colorOther: string = "#ececf0";

    /**
     * Function that decides the fill color of a cell. By default the color the icicle chose is used unchanged. The
     * text color follows from the color this function returns, and "self" and "bridge" cells follow the color of the
     * node they belong to.
     *
     * @param node Node for which the color should be returned. For a group of merged children, the node made for the
     *             group.
     * @param branch Index of the branch the node is in: the position of its ancestor among the sorted children of the
     *               root of the data. -1 for the root of the data.
     * @param depth Depth of the node in the data. For a group, the depth of the nodes it holds.
     * @param color The color the icicle chose for the node.
     * @return The fill color of the cell.
     */
    getColor: (node: DataNode, branch: number, depth: number, color: string) => string =
        (_node: DataNode, _branch: number, _depth: number, color: string) => color;

    /**
     * Function that returns true for the nodes that should be emphasised.
     *
     * @param node Node that should or should not be emphasised.
     */
    isHighlighted: (node: DataNode) => boolean = () => false;

    /**
     * Fill color of an emphasised cell. null keeps the normal fill color.
     */
    highlightColor: string | null = "#ffc107";

    /**
     * Stroke color of an emphasised cell.
     */
    highlightStrokeColor: string = "#8a5d00";

    /**
     * Stroke width (in pixels) of an emphasised cell.
     */
    highlightStrokeWidth: number = 1.5;

    /**
     * Should the cells show their labels?
     */
    enableLabels: boolean = true;

    /**
     * Should a cell with enough room show a second label line under its name?
     */
    enableSecondaryLabels: boolean = true;

    /**
     * Font family of the labels and headers.
     */
    fontFamily: string = "Roboto, 'Helvetica Neue', Helvetica, Arial, sans-serif";

    /**
     * Font size (in pixels) of the first label line.
     */
    fontSize: number = 12;

    /**
     * Font size (in pixels) of the second label line.
     */
    secondaryFontSize: number = 10;

    /**
     * Space (in pixels) between the border of a cell and its labels, and between the border of a header tab and its
     * text, so that headers and cell labels start at the same distance from the edge of a column. Labels are
     * shortened to fit between the paddings, and the second line is only shown when the cell has room for both lines
     * and the padding above and below them.
     */
    labelPadding: number = 6;

    /**
     * How long should a zoom animation take (in milliseconds)?
     */
    animationDuration: number = 500;

    /**
     * Should a click on a cell make that cell the root? A click on the current root makes its parent the root. The
     * same holds for Enter or Space on a focused cell, and Escape or Backspace makes the parent of the root the root.
     */
    enableRerootOnClick: boolean = true;

    /**
     * Callback that's called with the new root whenever the root of the visualization changes. When a group of merged
     * children is expanded, it is called with the node made for the group (see `enableExpandOther`).
     */
    rerootCallback: (node: DataNode) => void = () => {};

    /**
     * Callback that's called after every render with the levels that are shown and the levels the view has when every
     * level is shown (see `minLevelSize`), both in ascending order. An embedding application can use it to show, for
     * example, "levels 1-4 of 8".
     */
    visibleLevelsCallback: (visible: number[], all: number[]) => void = () => {};

    /**
     * Callback that's called whenever the user clicks on a cell, before the visualization zooms.
     */
    clickCallback: (node: DataNode) => void = () => {};

    /**
     * This function is called when the user's pointer starts to move over a cell. By default, this function does not
     * do anything, but it can be overwritten if requested.
     */
    mouseIn: (d: DataNode, mousePosition: {x: number, y: number}) => void = () => {};

    /**
     * This function is called when the user's pointer that was already over a cell moves. By default, this function
     * does not do anything, but it can be overwritten if requested.
     */
    mouseMove: (d: DataNode, mousePosition: {x: number, y: number}) => void = () => {};

    /**
     * This function is called when the user's pointer moves out of a cell (that it was previously already pointing
     * to). By default, this function does not do anything, but it can be overwritten if requested.
     */
    mouseOut: (d: DataNode) => void = () => {};

    /**
     * Returns the html to use as tooltip for current mouse position. This tooltip provides information to the user
     * about the node that's currently hovered by the mouse cursor.
     *
     * @param value Current node that's being hovered by the mouse cursor.
     * @param info What the icicle knows about the cell of the node.
     * @return A valid HTML-string that represents a tooltip.
     */
    getTooltip: (
        value: DataNode,
        info?: IcicleCellInfo
    ) => string = (value: DataNode, info?: IcicleCellInfo) => {
        return `
            <style>
                .unipept-tooltip {
                    padding: 10px;
                    border-radius: 5px;
                    background: rgba(0, 0, 0, 0.8);
                    color: #fff;
                }

                .unipept-tooltip div, .unipept-tooltip a {
                    font-family: Roboto, 'Helvetica Neue', Helvetica, Arial, sans-serif;
                }

                .unipept-tooltip div {
                    font-weight: bold;
                }
            </style>
            <div class="unipept-tooltip">
                <div>
                    ${this.getTooltipTitle(value)}
                </div>
                <a>
                    ${this.getTooltipText(value, info)}
                </a>
            </div>
        `
    };

    /**
     * Returns text that's being used for the title of a tooltip. This tooltip provides information to the user about
     * the node that's currently hovered by the mouse cursor.
     *
     * @param value Current node that's being hovered by the mouse cursor.
     * @return Text content that should be used for the header of the tooltip.
     */
    getTooltipTitle: (value: DataNode) => string = (value: DataNode) => value.name;

    /**
     * Returns text that's being used for the body of a tooltip. This tooltip provides information to the user about
     * the node that's currently hovered by the mouse cursor. For a group of merged children, it gives the number of
     * nodes in the group and their total, and whether the group is drawn smaller than its share; for a "self" cell,
     * the count that is in no child; for a node with children, also the part of its count that is in no child; and
     * for a node with hidden levels, that it has more levels below.
     *
     * @param x Current value for the node that's being hovered by the mouse cursor.
     * @param info What the icicle knows about the cell of the node.
     * @return Text content that should be used for the body of the tooltip.
     */
    getTooltipText: (x: DataNode, info?: IcicleCellInfo) => string = (x: DataNode, info?: IcicleCellInfo) => {
        const more = info?.hiddenLevels ? ", more levels below" : "";
        if (x.extra?.grouped) {
            return `${x.extra.grouped.length} nodes, ${x.count} hits${x.extra.notToScale ? ", not to scale" : ""}`;
        }
        if (x.extra?.selfOf) {
            return `${x.count} hits not in a child`;
        }
        const inChildren = x.children.reduce((sum: number, c: DataNode) => sum + c.count, 0);
        if (x.children.length > 0 && x.count > inChildren) {
            return `${x.count} hits, ${x.count - inChildren} not in a child${more}`;
        }
        return `${x.count} hits${more}`;
    };

    /**
     * Returns the label that should be displayed for a specific node (the first line of text in its cell).
     *
     * @param x Node for which the label should be rendered.
     * @return The label text, exactly as it should be used by the visualization.
     */
    getLabel: (x: DataNode) => string = (x: DataNode) => x.name;

    /**
     * Returns the second line of text of a cell, which is only shown when the cell has room for it.
     *
     * @param x Node for which the label should be rendered.
     * @return The label text, exactly as it should be used by the visualization.
     */
    getSecondaryLabel: (x: DataNode) => string = (x: DataNode) => x.count.toLocaleString("en-US");
}
