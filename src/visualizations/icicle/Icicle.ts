import * as d3 from "d3";

import IcicleSettings, { IcicleCellInfo } from "./IcicleSettings";
import IciclePreprocessor from "./IciclePreprocessor";
import IcicleLayout, { IcicleCell, IcicleView } from "./IcicleLayout";
import DataNode, { DataNodeLike } from "./../../DataNode";
import Tooltip from "./../../utilities/Tooltip";
import StyleUtilities from "./../../utilities/StyleUtilities";
import HostUtilities from "./../../utilities/HostUtilities";
import ColorUtils from "./../../color/ColorUtils";
import { Transition } from "./../../transition";

type Rect = { x: number, y: number, width: number, height: number };

/**
 * Maps a rectangle of one view onto the place it has in another view, one axis at a time.
 */
type ViewMapping = { sx: number, tx: number, sy: number, ty: number };

/**
 * Where a cell is drawn: at the start of a zoom (where it was in the previous view), at its end, and, for a cell that
 * leaves, where it would be in the new view.
 */
type CellRects = { start: (c: IcicleCell) => Rect, end: (c: IcicleCell) => Rect, gone: (c: IcicleCell) => Rect };

/**
 * A zoom into or out of an expanded group: the key and level of the cell of the group in the view it was expanded
 * from, and the direction.
 */
type Expansion = { key: string, level: number, into: boolean };

type MeasureContext = { font: string, measureText(text: string): { width: number } };

/**
 * What the icicle knows about a node of the data.
 */
type NodeRecord = { parent: DataNode | null, level: number | null, depth: number, branch: number };

const ROOT_COLOR = "#d9d9de";
const OTHER_COLOR = "#ececf0";
const HEADER_COLOR = "#e9e9ef";
const HEADER_TEXT_COLOR = "#2f2f3a";
const ZIGZAG = "M0,0 l2.5,-3 l3,6 l3,-6 l3,6 l2.5,-3";
const CHEVRON = "M-2,-4 L2,0 L-2,4";

// The marks: the zigzag of a group that is not to scale (the scale mark) and the chevron of a cell with hidden levels
// (the level mark). Sizes in pixels.
const SCALE_MARK_WIDTH = 14;
const SCALE_MARK_ROOM = 20;
const LEVEL_MARK_ROOM = 8;
const MARK_MIN_HEIGHT = 10;
const SCALE_MARK_MIN_LENGTH = 30;
const LEVEL_MARK_MIN_LENGTH = 12;
const MARK_OPACITY = 0.75;

// With `enableLabelWidths`, a column is at least and at most this many font sizes wide, before its minimum.
const LABEL_WIDTH_MIN = 4;
const LABEL_WIDTH_MAX = 20;

// The height of the headers, in header font sizes.
const HEADER_HEIGHT = 2.2;

// A branch color is mixed with white by this much at depth 1, this much more per level, and at most the maximum.
const LIGHTEN_START = 0.35;
const LIGHTEN_STEP = 0.1;
const LIGHTEN_MAX = 0.85;

// Text widths that are kept, and the width of a character (in font sizes) when text cannot be measured.
const TEXT_CACHE_SIZE = 5000;
const FALLBACK_CHAR_WIDTH = 0.6;

// Below these, a difference between two lengths (in pixels) or two scales is rounding.
const LENGTH_EPSILON = 1e-9;
const SCALE_EPSILON = 1e-9;

/**
 * Draws a hierarchy as levels of cells. The children of a cell divide it in proportion to their counts; a count that is
 * in no child takes no room, so a cell shows its share among its siblings rather than its count against the whole
 * chart, and the tooltip gives the count that is in no child.
 */
export default class Icicle {
    private readonly settings: IcicleSettings;
    private readonly root: DataNode;
    private readonly records: Map<DataNode, NodeRecord> = new Map();
    private readonly layout: IcicleLayout;

    private currentRoot: DataNode;
    private view: IcicleView | null = null;
    private rects: Map<string, Rect> = new Map();
    private cellElements: Map<string, SVGGElement> = new Map();
    private hoverPath: SVGGElement[] = [];

    private tooltip: Tooltip | null = null;

    private svg: d3.Selection<SVGSVGElement, unknown, null, undefined>;
    private headerGroup: d3.Selection<SVGGElement, unknown, null, undefined>;
    private cellGroup: d3.Selection<SVGGElement, unknown, null, undefined>;
    private clipRect: d3.Selection<SVGRectElement, unknown, null, undefined>;

    private resizeObserver: ResizeObserver | null = null;
    private readonly teardown = () => this.stopFollowing();
    private pendingSize: { width: number, height: number } | null = null;
    private frameRequest: number | null = null;

    private measureContext: MeasureContext | null = null;
    private readonly textWidths: Map<string, number> = new Map();

    constructor(
        // Public so that an embedding application can reach the rendered output, for example to export the SVG
        // that was drawn into it.
        public readonly element: HTMLElement,
        data: DataNodeLike,
        options: IcicleSettings = new IcicleSettings()
    ) {
        this.settings = this.fillOptions(options);

        if (this.settings.enableTooltips) {
            this.tooltip = Tooltip.create(this.element, this.settings.tooltipContainer);
        }

        this.initCss();
        this.initMeasureContext();

        this.root = new IciclePreprocessor().preprocessData(data);
        this.indexHierarchy();

        this.layout = new IcicleLayout({
            levelOf: (node: DataNode) => this.records.get(node)?.level ?? null,
            compare: this.settings.sortNodes,
            enableGrouping: this.settings.enableGrouping,
            groupMinShare: this.settings.groupMinShare,
            groupMaxChildren: this.settings.groupMaxChildren,
            otherLabel: this.settings.otherLabel,
            maxLevels: this.settings.levels,
            hideEmptyLevels: this.settings.hideEmptyLevels,
            skippedLevels: this.settings.skippedLevels
        });

        this.currentRoot = this.root;

        HostUtilities.clear(this.element, this.settings.tooltipContainer);

        this.svg = d3.select(this.element)
            .append("svg")
            .attr("version", "1.1")
            .attr("xmlns", "http://www.w3.org/2000/svg")
            .style("font-family", this.settings.font)
            // A drawing that follows its element must not keep that element (a flex or grid item, for example) from
            // getting narrower than the drawing.
            .style("max-width", this.settings.autoResize === "off" ? "none" : "100%")
            .on("contextmenu", (e: MouseEvent) => {
                // With zooming on, a right click anywhere in the drawing, on a cell or on an empty level, zooms out
                // where it can and never opens the context menu of the browser. With zooming off, the browser shows
                // its menu.
                if (this.settings.enableRerootOnClick) {
                    e.preventDefault();
                    this.zoomOut();
                }
            });
        this.setSvgSize();

        // Cells that move out of view during a zoom are cut off at the border of the room for the cells, so that they
        // do not cover the headers.
        const clipId = `icicle-clip-${Math.floor(Math.random() * 2 ** 32)}`;
        this.clipRect = this.svg.append("defs").append("clipPath").attr("id", clipId).append("rect");

        this.headerGroup = this.svg.append("g").attr("class", "headers");
        this.cellGroup = this.svg.append("g").attr("class", "cells").attr("clip-path", `url(#${clipId})`);

        this.adoptHostSize();
        this.render(this.root, true, false);
        this.followHost();
    }

    /**
     * Stops following the size of the element and, while the icicle still owns the element, removes what it drew and
     * its class, and hides its tooltip. Calling it again does nothing.
     */
    public destroy() {
        this.stopFollowing();
        HostUtilities.offClear(this.element, this.teardown);
        // An element that another visualization took over is left alone.
        if (this.ownsElement()) {
            Tooltip.hideFor(this.element, this.settings.tooltipContainer);
            this.svg.remove();
            this.element.classList.remove(this.settings.className);
        }
    }

    /**
     * Reset the current view of the visualization. The root of the data becomes the root of the visualization again.
     */
    public reset() {
        this.render(this.root, false);
    }

    /**
     * Change the root of the visualization to the node with a given ID. If no node was found, nothing happens. A group
     * of merged children has no ID of its own and cannot be the target. A node without a level has no cell: the view
     * then shows its visible descendants, and zooming out goes to the nearest ancestor with a cell. When ids repeat,
     * the first node with the id in tree order (depth first) is taken.
     *
     * @param nodeId ID of the node that should now become the new root of the tree.
     * @param triggerCallback Should the `rerootCallback` be triggered for this node?
     */
    public reroot(nodeId: number, triggerCallback: boolean = true) {
        const find = (n: DataNode): DataNode | undefined => n.id === nodeId
            ? n
            : n.children.reduce<DataNode | undefined>((found, c) => found ?? find(c), undefined);
        const node = find(this.root);
        if (node) {
            this.render(node, triggerCallback);
        }
    }

    /**
     * Change the size of the visualization. The current root is kept.
     *
     * @param newWidth The new width (in pixels).
     * @param newHeight The new height (in pixels).
     */
    public resize(newWidth: number, newHeight: number) {
        this.settings.width = newWidth;
        this.settings.height = newHeight;
        this.setSvgSize();
        this.render(this.currentRoot, false, false);
    }

    private fillOptions(options: any = undefined): IcicleSettings {
        const output = Object.assign(new IcicleSettings(), options);
        // Object.assign is shallow: padding that names only some sides keeps the default for the others.
        output.padding = Object.assign(new IcicleSettings().padding, options?.padding);
        return output;
    }

    private initCss() {
        const elementClass = this.settings.className;

        // The stylesheet is in the head of the document and holds only rules for interaction. Paint is set on the
        // elements, so that the SVG element alone renders the same picture.
        StyleUtilities.applyStyle(this.element, elementClass, `
            .${elementClass} svg {
                display: block;
            }
            .${elementClass} .cell {
                cursor: pointer;
            }
            .${elementClass} .cell text, .${elementClass} .cell path {
                pointer-events: none;
            }
            .${elementClass} .cell > .shape {
                transition: opacity .15s;
            }
            .${elementClass} svg.hovering .cell:not(.on-path) > .shape {
                opacity: .45;
            }
            .${elementClass} .cell:focus {
                outline: none;
            }
            .${elementClass} .cell:focus-visible > .shape > rect.main {
                stroke: #1a73e8;
                stroke-width: 2px;
            }
        `);
    }

    private setSvgSize() {
        this.svg
            .attr("viewBox", `0 0 ${this.settings.width} ${this.settings.height}`)
            .attr("width", this.settings.width)
            .attr("height", this.settings.height);
    }

    /**
     * Records the parent, level, depth and branch of every node of the data.
     */
    private indexHierarchy() {
        const branchOrder = this.root.children.slice().sort(this.settings.sortNodes);

        // `descendants` lists every parent before its children, which the clamping of levels relies on.
        for (const node of d3.hierarchy<DataNode>(this.root).descendants()) {
            const parent = node.parent ? this.records.get(node.parent.data)! : null;

            let ancestorLevel: number | null = null;
            for (let a = node.parent; a && ancestorLevel === null; a = a.parent) {
                ancestorLevel = this.records.get(a.data)!.level;
            }
            const requested = Math.round(this.settings.getLevel(node));
            const level = !Number.isFinite(requested) || requested < 0
                ? null
                : ancestorLevel === null ? requested : Math.max(requested, ancestorLevel + 1);

            this.records.set(node.data, {
                parent: node.parent?.data ?? null,
                level,
                depth: node.depth,
                branch: node.depth === 0 ? -1 : node.depth === 1 ? branchOrder.indexOf(node.data) : parent!.branch
            });
        }
    }

    // Following the size of the element.

    /**
     * The content box of the element, or null when it has no size (when it is hidden or not in a document).
     */
    private hostSize(): { width: number, height: number } | null {
        const view = this.element.ownerDocument.defaultView;
        if (!view || !this.element.isConnected) {
            return null;
        }
        const style = view.getComputedStyle(this.element);
        const px = (value: string) => Number.parseFloat(value) || 0;
        const width = this.element.clientWidth - px(style.paddingLeft) - px(style.paddingRight);
        const height = this.element.clientHeight - px(style.paddingTop) - px(style.paddingBottom);
        return width > 0 ? { width, height } : null;
    }

    private adoptHostSize() {
        const size = this.settings.autoResize === "off" ? null : this.hostSize();
        if (size) {
            this.applySize(size.width, size.height, false);
        }
    }

    /**
     * Is the drawing of this icicle still in the element? It is not after the element was cleared or taken over.
     */
    private ownsElement(): boolean {
        return this.svg.node()?.parentNode === this.element;
    }

    private followHost() {
        if (this.settings.autoResize === "off" || typeof ResizeObserver === "undefined") {
            return;
        }

        this.resizeObserver = new ResizeObserver((entries: ResizeObserverEntry[]) => {
            if (!this.ownsElement()) {
                this.stopFollowing();
                return;
            }
            // A detached or hidden element reports no size; it is laid out again once it has one.
            const box = entries[entries.length - 1].contentRect;
            if (box.width > 0) {
                this.pendingSize = { width: box.width, height: box.height };
                this.scheduleResize();
            }
        });
        this.resizeObserver.observe(this.element);
        HostUtilities.onClear(this.element, this.teardown);
    }

    /**
     * Lays out the latest size of the element once, at the next animation frame.
     */
    private scheduleResize() {
        if (this.frameRequest !== null) {
            return;
        }
        const view = this.element.ownerDocument.defaultView;
        const run = () => {
            this.frameRequest = null;
            const size = this.pendingSize;
            this.pendingSize = null;
            if (!this.ownsElement()) {
                this.stopFollowing();
            } else if (size) {
                this.applySize(size.width, size.height, true);
            }
        };
        this.frameRequest = view?.requestAnimationFrame ? view.requestAnimationFrame(run) : window.setTimeout(run, 0);
    }

    private stopFollowing() {
        this.resizeObserver?.disconnect();
        this.resizeObserver = null;
        this.pendingSize = null;
        if (this.frameRequest !== null) {
            const view = this.element.ownerDocument.defaultView;
            if (view?.cancelAnimationFrame) {
                view.cancelAnimationFrame(this.frameRequest);
            } else {
                window.clearTimeout(this.frameRequest);
            }
            this.frameRequest = null;
        }
    }

    private applySize(width: number, height: number, render: boolean) {
        const newWidth = Math.floor(width);
        const newHeight = this.settings.autoResize === "size" && height > 0 ? Math.floor(height) : this.settings.height;

        if (newWidth === this.settings.width && newHeight === this.settings.height) {
            return;
        }
        if (render) {
            this.resize(newWidth, newHeight);
        } else {
            this.settings.width = newWidth;
            this.settings.height = newHeight;
            this.setSvgSize();
        }
    }

    // Text.

    private initMeasureContext() {
        try {
            this.measureContext = typeof OffscreenCanvas !== "undefined"
                ? new OffscreenCanvas(1, 1).getContext("2d")
                : this.element.ownerDocument.createElement("canvas").getContext("2d");
        } catch (_e) {
            this.measureContext = null;
        }
    }

    private get headerFontSize(): number {
        return this.settings.fontSize - 1;
    }

    private get secondaryFontSize(): number {
        return Math.max(8, this.settings.fontSize - 2);
    }

    private textWidth(text: string, fontSize: number, weight: number = 400): number {
        const font = `${weight} ${fontSize}px ${this.settings.font}`;
        const key = `${font}\n${text}`;

        let width = this.textWidths.get(key);
        if (width === undefined) {
            if (this.measureContext) {
                this.measureContext.font = font;
                width = this.measureContext.measureText(text).width;
            } else {
                width = text.length * fontSize * FALLBACK_CHAR_WIDTH;
            }
            // Labels change with every view, so the cache only keeps the recent ones.
            if (this.textWidths.size > TEXT_CACHE_SIZE) {
                this.textWidths.clear();
            }
            this.textWidths.set(key, width);
        }
        return width;
    }

    /**
     * Shortens a text with an ellipsis until it fits in the given width. Returns an empty string when fewer than
     * three characters of a shortened text would fit.
     */
    private fitText(text: string, maxWidth: number, fontSize: number, weight: number = 400): string {
        if (maxWidth <= 0) {
            return "";
        }
        if (this.textWidth(text, fontSize, weight) <= maxWidth) {
            return text;
        }

        let low = 0;
        let high = text.length - 1;
        while (low < high) {
            const middle = Math.ceil((low + high) / 2);
            if (this.textWidth(text.slice(0, middle).trimEnd() + "…", fontSize, weight) <= maxWidth) {
                low = middle;
            } else {
                high = middle - 1;
            }
        }
        return low < 3 ? "" : text.slice(0, low).trimEnd() + "…";
    }

    // Geometry.

    private horizontal(): boolean {
        return this.settings.orientation !== "vertical";
    }

    private get headerSize(): number {
        return this.settings.levelNames.length > 0 ? Math.round(this.headerFontSize * HEADER_HEIGHT) : 0;
    }

    /**
     * The room inside the padding. The outer cells and headers reach its edges.
     */
    private area(): Rect {
        const p = this.settings.padding;
        const { width, height } = this.settings;
        return {
            x: p.left,
            y: p.top,
            width: Math.max(0, width - p.left - p.right),
            height: Math.max(0, height - p.top - p.bottom)
        };
    }

    /**
     * The room the cells are drawn in, split into the level axis and the count axis.
     */
    private frame() {
        const p = this.settings.padding;
        const { width, height } = this.settings;
        const [levelStart, levelEnd, countStart, countEnd, headerStart] = this.horizontal()
            ? [p.left, width - p.right, p.top + this.headerSize, height - p.bottom, p.top]
            : [p.top, height - p.bottom, p.left + this.headerSize, width - p.right, p.left];
        return {
            levelStart,
            levelLength: Math.max(0, levelEnd - levelStart),
            countStart,
            countLength: Math.max(0, countEnd - countStart),
            headerStart
        };
    }

    /**
     * The rectangle with the given start and size along the level axis and along the count axis.
     */
    private orient(levelStart: number, levelSize: number, countStart: number, countSize: number): Rect {
        return this.horizontal()
            ? { x: levelStart, width: levelSize, y: countStart, height: countSize }
            : { x: countStart, width: countSize, y: levelStart, height: levelSize };
    }

    /**
     * The start and size of a rectangle along the level axis and along the count axis (the inverse of `orient`).
     */
    private axes(rect: Rect) {
        return this.horizontal()
            ? { levelStart: rect.x, levelSize: rect.width, countStart: rect.y, countSize: rect.height }
            : { levelStart: rect.y, levelSize: rect.height, countStart: rect.x, countSize: rect.width };
    }

    /**
     * The relative size of each level: equal, or after the longest label in the column (see `enableLabelWidths`).
     */
    private levelWeights(view: IcicleView): number[] {
        const s = this.settings;
        if (!s.enableLabelWidths || !this.horizontal()) {
            return view.levels.map(() => 1);
        }
        const { countStart, countLength } = this.frame();
        const area = this.axes(this.area());

        // Only labels that are drawn count, each as wide as it is drawn. A cell that covers more than one shown level
        // has the room of all of them for its label, so it does not size any single column.
        const widest: Map<number, number> = new Map(view.levels.map(level => [level, LABEL_WIDTH_MIN * s.fontSize]));
        for (const cell of view.cells) {
            const height = this.insetSpan(countStart + cell.from * countLength, (cell.to - cell.from) * countLength,
                area.countStart, area.countStart + area.countSize)[1];
            const spans = view.levels.filter(l => l >= cell.startLevel && l <= cell.endLevel).length;
            if (cell.kind === "unit" || spans > 1 || !this.showsLabel(height)) {
                continue;
            }
            const info = this.infoFor(cell.node, cell);
            let width = this.textWidth(s.getLabel(cell.node, info), s.fontSize);
            if (this.showsSecondaryLabel(height)) {
                width = Math.max(width, this.textWidth(s.getSecondaryLabel(cell.node, info), this.secondaryFontSize));
            }
            const marks = height >= MARK_MIN_HEIGHT ? this.marksRoom(this.compressed(cell), cell.hiddenLevels) : 0;
            width += 2 * s.labelPadding + marks + s.cellGap;
            const max = LABEL_WIDTH_MAX * s.fontSize;
            widest.set(cell.startLevel, Math.min(max, Math.max(widest.get(cell.startLevel)!, width)));
        }
        return view.levels.map(level => widest.get(level)!);
    }

    /**
     * The least room each level needs: `minLevelSize`, and in the horizontal orientation the width of its header.
     */
    private columnMinimums(levels: number[]): number[] {
        const s = this.settings;
        return levels.map(level => {
            const name = this.horizontal() ? s.levelNames[level] || "" : "";
            const header = name
                ? this.textWidth(name, this.headerFontSize, 600) + 2 * s.labelPadding + s.cellGap + 1
                : 0;
            return Math.max(header, s.minLevelSize);
        });
    }

    /**
     * Divides the level axis by the weights, giving every column at least its minimum while the minimums fit.
     */
    private columnSizes(levels: number[], weights: number[], length: number): number[] {
        const totalWeight = d3.sum(weights) || 1;
        const minimums = this.columnMinimums(levels);
        if (d3.sum(minimums) > length + LENGTH_EPSILON) {
            return weights.map(w => length * w / totalWeight);
        }

        // Columns below their minimum are set to it, and the others share the rest, until none is below.
        const fixed = new Set<number>();
        for (;;) {
            const fixedLength = d3.sum(Array.from(fixed), i => minimums[i]);
            const freeWeight = d3.sum(weights, (w, i) => fixed.has(i) ? 0 : w) || 1;
            const sizes = weights.map((w, i) => fixed.has(i) ? minimums[i] : (length - fixedLength) * w / freeWeight);
            const below = sizes.map((size, i) => !fixed.has(i) && size < minimums[i] - LENGTH_EPSILON ? i : -1)
                .filter(i => i >= 0);
            if (below.length === 0) {
                return sizes;
            }
            below.forEach(i => fixed.add(i));
        }
    }

    /**
     * The number of first levels whose minimums fit, at least two (see `minLevelSize`).
     */
    private fittingLevels(levels: number[], levelLength: number): number {
        if (this.settings.minLevelSize <= 0 || levels.length <= 2) {
            return levels.length;
        }
        let total = 0;
        let shown = 0;
        for (const minimum of this.columnMinimums(levels)) {
            total += minimum;
            if (total > levelLength + LENGTH_EPSILON) {
                break;
            }
            shown++;
        }
        return Math.max(2, shown);
    }

    /**
     * Lays out the view of a root: one placement, limited to the levels that fit (see `IcicleLayout.view` for the
     * levels it always reaches).
     */
    private computeView(root: DataNode): { view: IcicleView, all: number[] } {
        const s = this.settings;
        const frame = this.frame();
        // The sizes in the settings become fractions of the count axis, which is never taken as shorter than a pixel.
        const countLength = Math.max(1, frame.countLength);

        const placement = this.layout.place(root, s.minCellSize / countLength, s.minNodeSize / countLength);
        const full = this.layout.view(placement);
        const fitting = this.fittingLevels(full.levels, frame.levelLength);
        const view = fitting < full.levels.length ? this.layout.view(placement, full.levels[fitting - 1]) : full;

        return { view, all: full.levels };
    }

    /**
     * Computes the rectangle of every cell of a view (without the gap between cells), and the place of each level.
     */
    private computeRects(view: IcicleView): { rects: Map<string, Rect>, columns: Map<number, [number, number]> } {
        const frame = this.frame();
        const sizes = this.columnSizes(view.levels, this.levelWeights(view), frame.levelLength);

        const columns: Map<number, [number, number]> = new Map();
        let position = frame.levelStart;
        view.levels.forEach((level, i) => {
            columns.set(level, [position, position + sizes[i]]);
            position += sizes[i];
        });

        const rects: Map<string, Rect> = new Map();
        for (const cell of view.cells) {
            let levelFrom = Infinity;
            let levelTo = -Infinity;
            for (const [level, [start, end]] of columns) {
                if (level >= cell.startLevel && level <= cell.endLevel) {
                    levelFrom = Math.min(levelFrom, start);
                    levelTo = Math.max(levelTo, end);
                }
            }
            const countFrom = frame.countStart + cell.from * frame.countLength;
            const countTo = frame.countStart + cell.to * frame.countLength;
            rects.set(cell.key, this.orient(levelFrom, levelTo - levelFrom, countFrom, countTo - countFrom));
        }
        return { rects, columns };
    }

    /**
     * The mapping from the rectangles of the new view onto the old view, based on a cell both views draw: the new
     * root when zooming in, the old root when zooming out. Null when the views share no such cell.
     */
    private viewMapping(
        newView: IcicleView,
        newRects: Map<string, Rect>,
        expansion: Expansion | null
    ): ViewMapping | null {
        if (!this.view) {
            return null;
        }
        // Into or out of an expanded group: along the count axis, the cell of the group maps onto the root cell that
        // stands for its parent, so that the members grow out of the group or shrink into it. Along the level axis,
        // the part from the start of the parent to the column of the members maps onto itself.
        if (expansion) {
            const [expanded, expandedRects, collapsedRects] = expansion.into
                ? [newView, newRects, this.rects]
                : [this.view, this.rects, newRects];
            const member = expanded.cells.find(c => c.startLevel === expansion.level && c.key !== expanded.rootKey);
            const inExpanded = this.levelSpan(expandedRects.get(expanded.rootKey),
                member && expandedRects.get(member.key), expandedRects.get(expanded.rootKey));
            const inCollapsed = this.levelSpan(collapsedRects.get(expanded.rootKey),
                collapsedRects.get(expansion.key), collapsedRects.get(expansion.key));
            const mapping = expansion.into
                ? Icicle.mappingBetween(inCollapsed, inExpanded)
                : Icicle.mappingBetween(inExpanded, inCollapsed);
            if (mapping) {
                return mapping;
            }
        }
        for (const key of [newView.rootKey, this.view.rootKey]) {
            const mapping = Icicle.mappingBetween(this.rects.get(key), newRects.get(key));
            if (mapping) {
                return mapping;
            }
        }
        return null;
    }

    /**
     * When a new view expands a group of the current view, or the current view is an expanded group of the new view:
     * the key and level of the cell of that group and the direction. Null otherwise.
     */
    private expansion(newView: IcicleView): Expansion | null {
        if (!this.view) {
            return null;
        }
        const into = this.layout.groupOf(newView.root);
        if (into && newView.rootKey && this.rects.has(into.key)) {
            return { key: into.key, level: into.level, into: true };
        }
        const out = this.layout.groupOf(this.view.root);
        if (out && this.view.rootKey && newView.cells.some(c => c.key === out.key)) {
            return { key: out.key, level: out.level, into: false };
        }
        return null;
    }

    /**
     * The rectangle that runs along the level axis from the start of one rectangle to the start of another, and along
     * the count axis as a third. Undefined when one is missing.
     */
    private levelSpan(from: Rect | undefined, to: Rect | undefined, count: Rect | undefined): Rect | undefined {
        if (!from || !to || !count) {
            return undefined;
        }
        const { levelStart } = this.axes(from);
        const { countStart, countSize } = this.axes(count);
        return this.orient(levelStart, this.axes(to).levelStart - levelStart, countStart, countSize);
    }

    /**
     * The mapping that takes a rectangle of the new view onto one of the old view. Null when one is missing or empty.
     */
    private static mappingBetween(before: Rect | undefined, after: Rect | undefined): ViewMapping | null {
        if (!before || !after || [before.width, after.width, before.height, after.height].some(size => size <= 0)) {
            return null;
        }
        const sx = before.width / after.width;
        const sy = before.height / after.height;
        return { sx, tx: before.x - sx * after.x, sy, ty: before.y - sy * after.y };
    }

    private static mapRect(rect: Rect, m: ViewMapping): Rect {
        return {
            x: m.sx * rect.x + m.tx,
            y: m.sy * rect.y + m.ty,
            width: m.sx * rect.width,
            height: m.sy * rect.height
        };
    }

    private static invertRect(rect: Rect, m: ViewMapping): Rect {
        return {
            x: (rect.x - m.tx) / m.sx,
            y: (rect.y - m.ty) / m.sy,
            width: rect.width / m.sx,
            height: rect.height / m.sy
        };
    }

    /**
     * What a cell loses on a side along an axis of this length: half the gap, but at most a quarter of the length,
     * so that a gap never hides a thin cell.
     */
    private halfGap(length: number): number {
        return Math.min(this.settings.cellGap / 2, Math.max(0, length) / 4);
    }

    /**
     * The start and length of a cell along one axis, from `low` to `high`, once the gap is taken off: `halfGap` on
     * each side, but nothing on a side at `low` or `high`.
     */
    private insetSpan(start: number, length: number, low: number, high: number): [number, number] {
        const gap = this.halfGap(length);
        const before = start <= low + LENGTH_EPSILON ? 0 : gap;
        const after = start + length >= high - LENGTH_EPSILON ? 0 : gap;
        return [start + before, Math.max(0, length - before - after)];
    }

    /**
     * The drawn rectangle of a cell: the gap taken off each side that is not at the edge of the area (see `insetSpan`).
     */
    private inset(rect: Rect): Rect {
        const area = this.area();
        const [x, width] = this.insetSpan(rect.x, rect.width, area.x, area.x + area.width);
        const [y, height] = this.insetSpan(rect.y, rect.height, area.y, area.y + area.height);
        return { x, y, width, height };
    }

    /**
     * The drawn rectangle of a cell, from the rectangles a function gives for the cells of the view. The bridge of a
     * unit starts inside the cell it joins, by the corner radius of that cell plus the largest corner radius the bridge
     * can get plus one pixel (but never more than the size of that cell): enough to cover both rounded corners at the
     * junction, so that the two read as one shape without a seam.
     */
    private shapeRect(cell: IcicleCell, raw: (c: IcicleCell) => Rect): Rect {
        const inner = this.inset(raw(cell));
        if (cell.kind !== "unit" || !cell.parent) {
            return inner;
        }
        const parentRect = this.shapeRect(cell.parent, raw);
        const parent = this.axes(parentRect);
        const own = this.axes(inner);
        const radius = Math.min(this.settings.cornerRadius, own.countSize / 4);
        const overlap = Math.min(this.radiusOf(parentRect) + radius + 1, parent.levelSize);
        const start = parent.levelStart + parent.levelSize - overlap;
        return this.orient(start, own.levelStart + own.levelSize - start, own.countStart, own.countSize);
    }

    private radiusOf(rect: Rect): number {
        const side = Math.min(rect.width, rect.height);
        return side < 4 ? 0 : Math.min(this.settings.cornerRadius, side / 4);
    }

    // What the functions in the settings get.

    /**
     * The info about a node (and its cell, when it has one) that the function settings get.
     */
    private infoFor(node: DataNode, cell?: IcicleCell): IcicleCellInfo {
        const group = this.layout.groupOf(node);
        const expandedGroup = cell?.expandedGroup ?? null;
        const members = group ? node : expandedGroup;
        const grouped = members ? this.layout.dataMembersOf(members) : [];
        const record = this.records.get(group ? grouped[0] : node);
        return {
            kind: group ? "other" : "node",
            grouped,
            parent: group ? this.layout.dataParentOf(node) ?? null : record?.parent ?? null,
            branch: record?.branch ?? -1,
            depth: record?.depth ?? 0,
            hiddenLevels: cell?.hiddenLevels ?? false,
            notToScale: !!cell && this.compressed(cell),
            expandedGroup
        };
    }

    /**
     * Is the cell a group drawn smaller than its share, to make room for `minNodeSize`?
     */
    private compressed(cell: IcicleCell): boolean {
        return cell.kind === "other" && cell.scale < 1 - SCALE_EPSILON;
    }

    /**
     * The cell whose node, color and group stand for a cell: a unit stands for the cell it belongs to (for a unit
     * inside a unit, the cell of the outer unit). Null for a unit below a root without a cell.
     */
    private owner(cell: IcicleCell): IcicleCell | null {
        let current: IcicleCell | null = cell;
        while (current && current.kind === "unit") {
            current = current.parent;
        }
        return current;
    }

    private colorOf(cell: IcicleCell): string {
        const target = this.owner(cell)!;
        const info = this.infoFor(target.node, target);
        const palette = this.settings.colorPalette;

        let color: string;
        if (info.kind === "other") {
            color = OTHER_COLOR;
        } else if (info.branch < 0 || palette.length === 0) {
            color = ROOT_COLOR;
        } else {
            const lighten = Math.min(LIGHTEN_START + LIGHTEN_STEP * (info.depth - 1), LIGHTEN_MAX);
            color = d3.rgb(d3.interpolateLab(palette[info.branch % palette.length], "#fff")(lighten)).formatHex();
        }
        return this.settings.getColor(target.node, color, info);
    }

    // Rendering.

    private render(root: DataNode, triggerCallback: boolean = true, animate: boolean = true) {
        const s = this.settings;
        this.currentRoot = root;
        this.clearHoverPath();

        const { view, all } = this.computeView(root);
        const { rects, columns } = this.computeRects(view);
        const expansion = animate ? this.expansion(view) : null;
        const mapping = animate ? this.viewMapping(view, rects, expansion) : null;
        const oldRects = this.rects;
        this.view = view;
        this.rects = rects;

        const duration = animate ? s.animationDuration : 0;
        this.renderHeaders(view, columns, duration);
        this.setClip();
        const fading = mapping ? expansion?.key ?? null : null;
        const cells = this.renderCells(view, { rects, old: oldRects, mapping }, duration, fading);
        this.renderLabels(cells, rects, duration);

        if (triggerCallback) {
            s.rerootCallback(root, this.infoFor(root));
        }
        s.visibleLevelsCallback(view.levels.slice(), all.slice());
    }

    /**
     * The zoom transition of a selection.
     */
    private zoomTransition<E extends d3.BaseType, D>(selection: d3.Selection<E, D, any, any>, duration: number) {
        return selection.transition("zoom").duration(duration).ease(Transition.easeInEaseOutCubic);
    }

    /**
     * Sets the position, size and corners of the rectangles of a selection or transition of cells.
     */
    private setRects(target: any, rectOf: (d: IcicleCell) => Rect) {
        const cache: Map<IcicleCell, Rect> = new Map();
        const get = (d: IcicleCell) => cache.get(d) ?? cache.set(d, rectOf(d)).get(d)!;
        target.attr("x", (d: IcicleCell) => get(d).x)
            .attr("y", (d: IcicleCell) => get(d).y)
            .attr("width", (d: IcicleCell) => get(d).width)
            .attr("height", (d: IcicleCell) => get(d).height)
            .attr("rx", (d: IcicleCell) => this.radiusOf(get(d)))
            .attr("ry", (d: IcicleCell) => this.radiusOf(get(d)));
    }

    /**
     * Fades a selection in once the cells have reached their new place.
     */
    private fadeIn(target: d3.Selection<any, any, any, any>, duration: number, opacity: number = 1) {
        target.transition("fade").delay(duration).duration(duration === 0 ? 0 : 150).style("opacity", opacity);
    }

    /**
     * Draws the cells of a view. With `skippedLevels` "bridge", a unit is drawn as a bridge in the group of the cell it
     * belongs to, so that the two are one shape for hovering, dimming and clicking; with "empty", nothing is drawn for
     * a unit. A cell that enters starts where it was in the previous view
     * (`places.mapping`), and a cell that leaves moves to where it would be in the new view; without such a place,
     * they fade.
     */
    private renderCells(
        view: IcicleView,
        places: { rects: Map<string, Rect>, old: Map<string, Rect>, mapping: ViewMapping | null },
        duration: number,
        fading: string | null
    ): d3.Selection<SVGGElement, IcicleCell, SVGGElement, unknown> {
        const s = this.settings;
        const mapping = places.mapping;
        const rectsAt = Icicle.cellRects(places.rects, places.old, mapping);

        const bridges: Map<string, IcicleCell[]> = new Map();
        const units = s.skippedLevels === "bridge" ? view.cells.filter(c => c.kind === "unit") : [];
        for (const cell of units) {
            const owner = this.owner(cell);
            if (owner) {
                bridges.set(owner.key, (bridges.get(owner.key) ?? []).concat(cell));
            }
        }

        const cells = this.cellGroup.selectAll<SVGGElement, IcicleCell>("g.cell")
            .data(view.cells.filter(c => c.kind !== "unit"), (d: IcicleCell) => d.key);

        // The cell of a group that is expanded or collapsed fades, as its members take its place.
        const entering = cells.enter()
            .append("g")
            .attr("class", "cell")
            .style("opacity", (d: IcicleCell) => (mapping || duration === 0) && d.key !== fading ? 1 : 0);
        this.attachHandlers(entering);
        entering.append("g").attr("class", "shape").append("rect").attr("class", "main");
        entering.append("text").attr("class", "label").style("opacity", 0);
        entering.append("text").attr("class", "secondary-label").style("opacity", 0);
        this.setRects(entering.select("rect.main"), (d: IcicleCell) => this.shapeRect(d, rectsAt.start));

        const merged = entering.merge(cells);
        merged.attr("class", (d: IcicleCell) => `cell ${d.kind}`)
            .attr("tabindex", s.enableRerootOnClick ? 0 : null)
            .attr("role", s.enableRerootOnClick ? "button" : null)
            .attr("aria-label", (d: IcicleCell) => s.enableRerootOnClick ? this.ariaLabel(d) : null);
        merged.select("rect.main").style("fill", (d: IcicleCell) => this.colorOf(d));
        const moving = this.zoomTransition(merged, duration).style("opacity", 1);
        this.setRects(moving.select("rect.main"), (d: IcicleCell) => this.shapeRect(d, rectsAt.end));
        this.renderBridges(merged, bridges, rectsAt, duration);

        const leaving = cells.exit<IcicleCell>().attr("class", "cell-exit").style("pointer-events", "none");
        leaving.selectAll("text, path").style("opacity", 0);
        const away = this.zoomTransition(leaving, duration)
            .style("opacity", (d: IcicleCell) => mapping && d.key !== fading ? 1 : 0)
            .remove();
        this.setRects(away.select("rect.main"), (d: IcicleCell) => this.shapeRect(d, rectsAt.gone));
        this.setRects(this.zoomTransition(leaving.selectAll<SVGRectElement, IcicleCell>("rect.bridge"), duration),
            (b: IcicleCell) => this.shapeRect(b, rectsAt.gone));

        this.cellElements = new Map();
        merged.order().each((d: IcicleCell, i: number, groups: ArrayLike<SVGGElement>) => {
            this.cellElements.set(d.key, groups[i]);
        });
        return merged;
    }

    private static cellRects(rects: Map<string, Rect>, old: Map<string, Rect>, mapping: ViewMapping | null): CellRects {
        return {
            start: (c: IcicleCell) => mapping ? Icicle.mapRect(rects.get(c.key)!, mapping) : rects.get(c.key)!,
            end: (c: IcicleCell) => rects.get(c.key)!,
            gone: (c: IcicleCell) => {
                const before = old.get(c.key);
                if (!before) {
                    return { x: 0, y: 0, width: 0, height: 0 };
                }
                return mapping ? Icicle.invertRect(before, mapping) : before;
            }
        };
    }

    /**
     * Draws the bridges of the units of each cell in the shape of that cell, in its color.
     */
    private renderBridges(
        cells: d3.Selection<SVGGElement, IcicleCell, SVGGElement, unknown>,
        bridges: Map<string, IcicleCell[]>,
        rectsAt: CellRects,
        duration: number
    ) {
        cells.each((d: IcicleCell, i: number, groups: ArrayLike<SVGGElement>) => {
            const own = d3.select(groups[i]).select<SVGGElement>("g.shape")
                .selectAll<SVGRectElement, IcicleCell>("rect.bridge")
                .data(bridges.get(d.key) ?? [], (b: IcicleCell) => b.key);
            const added = own.enter().append("rect").attr("class", "bridge");
            this.setRects(added, (b: IcicleCell) => this.shapeRect(b, rectsAt.start));
            const all = added.merge(own).style("fill", this.colorOf(d));
            this.setRects(this.zoomTransition(all, duration), (b: IcicleCell) => this.shapeRect(b, rectsAt.end));
            this.setRects(this.zoomTransition(own.exit<IcicleCell>(), duration).remove(),
                (b: IcicleCell) => this.shapeRect(b, rectsAt.gone));
        });
    }

    private attachHandlers(cells: d3.Selection<SVGGElement, IcicleCell, SVGGElement, unknown>) {
        const s = this.settings;
        const event = (d: IcicleCell) => ({ node: d.node, info: this.infoFor(d.node, d) });
        cells.on("click", (_e: MouseEvent, d: IcicleCell) => this.click(d))
            .on("keydown", (e: KeyboardEvent, d: IcicleCell) => this.keydown(e, d))
            .on("mouseover", (e: MouseEvent, d: IcicleCell) => {
                const { node, info } = event(d);
                this.setHoverPath(d);
                s.mouseIn(node, { x: e.clientX, y: e.clientY }, info);
                this.tooltip?.show(e, s.getTooltip(node, info));
            })
            .on("mousemove", (e: MouseEvent, d: IcicleCell) => {
                const { node, info } = event(d);
                s.mouseMove(node, { x: e.clientX, y: e.clientY }, info);
                this.tooltip?.move(e);
            })
            .on("mouseout", (_e: MouseEvent, d: IcicleCell) => {
                const { node, info } = event(d);
                this.clearHoverPath();
                s.mouseOut(node, info);
                this.tooltip?.hide();
            });
    }

    private ariaLabel(d: IcicleCell): string {
        const s = this.settings;
        const info = this.infoFor(d.node, d);
        const group = info.expandedGroup
            ? `, ${info.expandedGroup.name}: ${s.formatNodeCount(info.grouped.length)}`
            : "";
        const more = d.hiddenLevels ? `, more ${s.levelsName} below` : "";
        return `${s.getLabel(d.node, info)}, ${s.getSecondaryLabel(d.node, info)}${group}${more}`;
    }

    /**
     * Does a cell with this drawn height (along the count axis, after the gap) show its label?
     */
    private showsLabel(height: number): boolean {
        return height >= this.settings.fontSize + 2;
    }

    private showsSecondaryLabel(height: number): boolean {
        return height >= this.settings.fontSize + this.secondaryFontSize + 2 + 2 * this.settings.labelPadding;
    }

    /**
     * The room the marks take from the label line in the horizontal orientation.
     */
    private marksRoom(scaleMark: boolean, levelMark: boolean): number {
        return this.horizontal() ? (scaleMark ? SCALE_MARK_ROOM : 0) + (levelMark ? LEVEL_MARK_ROOM : 0) : 0;
    }

    /**
     * The two label lines of a cell and where they go, in its drawn rectangle.
     */
    private labelsFor(cell: IcicleCell, rect: Rect, info: IcicleCellInfo, marks: number) {
        const s = this.settings;
        const lines = { name: "", secondary: "", x: rect.x + s.labelPadding, nameY: 0, secondaryY: 0 };
        if (!this.showsLabel(rect.height)) {
            return lines;
        }

        const room = rect.width - 2 * s.labelPadding - marks;
        lines.name = this.fitText(s.getLabel(cell.node, info), room, s.fontSize);
        lines.nameY = rect.y + Math.min(s.labelPadding, (rect.height - s.fontSize) / 2) + s.fontSize * 0.8;

        if (lines.name && this.showsSecondaryLabel(rect.height)) {
            lines.secondary = this.fitText(s.getSecondaryLabel(cell.node, info), room, this.secondaryFontSize);
            lines.secondaryY = lines.nameY + 2 + this.secondaryFontSize;
        }
        return lines;
    }

    /**
     * Where the zigzag of a group that is not to scale goes, or null when there is no room for it: at the end of the
     * label line, or at the bottom of a narrow cell in the vertical orientation.
     */
    private scaleMarkPosition(cell: IcicleCell, rect: Rect): string | null {
        const s = this.settings;
        if (!this.compressed(cell)) {
            return null;
        }
        if (this.horizontal()) {
            const y = rect.y + Math.min(s.labelPadding + s.fontSize * 0.45, rect.height / 2);
            return rect.height >= MARK_MIN_HEIGHT && rect.width >= SCALE_MARK_MIN_LENGTH
                ? `translate(${rect.x + rect.width - s.labelPadding - SCALE_MARK_WIDTH},${y})`
                : null;
        }
        const bottom = rect.y + rect.height - Math.max(5, s.labelPadding);
        return rect.width >= SCALE_MARK_WIDTH + 3 && rect.height >= 3 * s.fontSize
            ? `translate(${rect.x + (rect.width - SCALE_MARK_WIDTH) / 2},${bottom})`
            : null;
    }

    /**
     * Where the chevron of a node with hidden levels goes, or null when there is no room for it: at the far edge,
     * pointing towards the hidden levels.
     */
    private levelMarkPosition(cell: IcicleCell, rect: Rect): string | null {
        const s = this.settings;
        if (!cell.hiddenLevels || rect.width < LEVEL_MARK_MIN_LENGTH || rect.height < MARK_MIN_HEIGHT) {
            return null;
        }
        if (this.horizontal()) {
            const x = rect.x + rect.width - Math.min(s.labelPadding, rect.width / 4) - 2;
            const y = rect.y + Math.min(s.labelPadding + s.fontSize * 0.45, rect.height / 2);
            return `translate(${x},${y}) rotate(0)`;
        }
        const y = rect.y + rect.height - Math.min(s.labelPadding, rect.height / 4) - 2;
        return `translate(${rect.x + rect.width / 2},${y}) rotate(90)`;
    }

    private renderLabels(
        cells: d3.Selection<SVGGElement, IcicleCell, SVGGElement, unknown>,
        rects: Map<string, Rect>,
        duration: number
    ) {
        const s = this.settings;

        cells.each((d: IcicleCell, i: number, groups: ArrayLike<SVGGElement>) => {
            const g = d3.select(groups[i]);
            const rect = this.inset(rects.get(d.key)!);
            const color = ColorUtils.getReadableColorFor(this.colorOf(d));
            const scaleMark = this.scaleMarkPosition(d, rect);
            const levelMark = this.levelMarkPosition(d, rect);
            const lines = this.labelsFor(d, rect, this.infoFor(d.node, d), this.marksRoom(!!scaleMark, !!levelMark));

            const update = (selector: string, text: string, y: number, fontSize: number) => {
                const label = g.select<SVGTextElement>(selector)
                    .style("fill", color)
                    .style("font-size", fontSize + "px");
                const changed = label.text() !== text;
                if (changed) {
                    // A label that changes is only shown once its cell has reached its new size.
                    label.interrupt("fade").style("opacity", 0).text(text);
                }
                this.zoomTransition(label, duration).attr("x", lines.x).attr("y", y);
                // The inline opacity, which the transitions set, says whether the label is shown already.
                if (changed || label.node()!.style.opacity !== "1") {
                    this.fadeIn(label, duration, text ? 1 : 0);
                }
            };
            update("text.label", lines.name, lines.nameY, s.fontSize);
            update("text.secondary-label", lines.secondary, lines.secondaryY, this.secondaryFontSize);

            this.updateMark(g, "scale-mark", ZIGZAG, scaleMark, color, duration);
            this.updateMark(g, "level-mark", CHEVRON, levelMark, color, duration);
        });
    }

    /**
     * Draws a mark at the given position in a cell, or removes it when the position is null.
     */
    private updateMark(
        g: d3.Selection<SVGGElement, unknown, null, undefined>,
        name: string,
        path: string,
        position: string | null,
        color: string,
        duration: number
    ) {
        let mark = g.select<SVGPathElement>(`path.${name}`);
        if (position === null) {
            mark.remove();
            return;
        }
        if (mark.empty()) {
            mark = g.append("path")
                .attr("class", name)
                .attr("d", path)
                .attr("transform", position)
                .style("fill", "none")
                .style("stroke-width", 1.5)
                .style("stroke-linecap", "round")
                .style("stroke-linejoin", "round")
                .style("opacity", 0);
        }
        mark.style("stroke", color);
        this.zoomTransition(mark, duration).attr("transform", position);
        this.fadeIn(mark, duration, MARK_OPACITY);
    }

    private setClip() {
        const f = this.frame();
        const rect = this.orient(f.levelStart, f.levelLength, f.countStart, f.countLength);
        this.clipRect.attr("x", rect.x).attr("y", rect.y).attr("width", rect.width).attr("height", rect.height);
    }

    private renderHeaders(view: IcicleView, columns: Map<number, [number, number]>, duration: number) {
        const s = this.settings;
        const frame = this.frame();
        const data = view.levels.filter(level => !!s.levelNames[level]);

        const headers = this.headerGroup.selectAll<SVGGElement, number>("g.header")
            .data(data, (level: number) => String(level));
        headers.exit().remove();

        const entering = headers.enter().append("g").attr("class", "header").style("opacity", 0);
        entering.append("rect").style("fill", HEADER_COLOR);
        entering.append("text")
            .style("fill", HEADER_TEXT_COLOR)
            .style("font-size", this.headerFontSize + "px")
            .style("font-weight", 600);

        entering.merge(headers).each((level: number, i: number, groups: ArrayLike<SVGGElement>) => {
            const [start, end] = columns.get(level)!;
            const g = d3.select(groups[i]);
            const isNew = entering.nodes().includes(groups[i]);

            // The tab spans its column (or row) with the same gap as the cells.
            const tab = this.inset(this.orient(start, end - start, frame.headerStart, this.headerSize));
            const { levelStart, levelSize, countStart, countSize } = this.axes(tab);
            const middle = countStart + (countSize + this.headerFontSize * 0.7) / 2;
            // Rotated a quarter turn in the vertical orientation, reading along its row from the bottom up.
            const transform = this.horizontal()
                ? `translate(${levelStart + s.labelPadding},${middle})`
                : `translate(${middle},${levelStart + levelSize - s.labelPadding}) rotate(-90)`;

            const label = g.select("text")
                .text(this.fitText(s.levelNames[level], levelSize - 2 * s.labelPadding, this.headerFontSize, 600));
            const background = g.select("rect").attr("rx", this.radiusOf(tab)).attr("ry", this.radiusOf(tab));

            if (isNew) {
                label.attr("transform", transform);
                background.attr("x", tab.x).attr("y", tab.y).attr("width", tab.width).attr("height", tab.height);
                this.fadeIn(g, duration);
            } else {
                this.zoomTransition(label, duration).attr("transform", transform);
                this.zoomTransition(background, duration)
                    .attr("x", tab.x).attr("y", tab.y).attr("width", tab.width).attr("height", tab.height);
                g.transition("fade").duration(duration).style("opacity", 1);
            }
        });
    }

    // Interaction.

    private click(target: IcicleCell) {
        this.settings.clickCallback(target.node, this.infoFor(target.node, target));

        if (!this.settings.enableRerootOnClick) {
            return;
        }
        if (target.key === this.view?.rootKey) {
            this.zoomOut();
        } else if (target.kind !== "other" || this.settings.enableExpandOther) {
            this.render(target.node);
        }
    }

    /**
     * Makes the parent of the current root the root, if it has one. Returns whether it did.
     */
    private zoomOut(): boolean {
        const parent = this.zoomOutTarget();
        if (parent) {
            this.render(parent);
        }
        return !!parent;
    }

    /**
     * Where zooming out goes: for an expanded group, the view it was expanded from; for a node, its parent, passing
     * nodes without a level, which have no cell to come back to. Null at the root of the data.
     */
    private zoomOutTarget(): DataNode | null {
        const group = this.layout.groupOf(this.currentRoot);
        if (group) {
            return group.zoomOutTo;
        }
        let parent = this.records.get(this.currentRoot)?.parent ?? null;
        while (parent && parent !== this.root && this.records.get(parent)?.level === null) {
            parent = this.records.get(parent)!.parent;
        }
        return parent;
    }

    /**
     * Enter and Space act as a click; Escape and Backspace zoom out. After a zoom, the focus goes to the cell the user
     * came from when zooming out (the group, for an expanded group), or else to the root cell of the new view, or else
     * to the first cell.
     */
    private keydown(event: KeyboardEvent, cell: IcicleCell) {
        if (!this.settings.enableRerootOnClick) {
            return;
        }
        const before = this.currentRoot;
        const cameFrom = [this.layout.groupOf(before)?.key, this.view?.rootKey];
        let out: boolean;
        if (event.key === "Enter" || event.key === " ") {
            out = cell.key === this.view?.rootKey;
            this.click(cell);
        } else if (event.key === "Escape" || event.key === "Backspace") {
            out = true;
            this.zoomOut();
        } else {
            return;
        }
        event.preventDefault();

        if (this.currentRoot !== before) {
            const keys = (out ? cameFrom : []).concat(this.view?.rootKey);
            const target = keys.map(key => key ? this.cellElements.get(key) : undefined).find(e => !!e)
                ?? this.cellElements.values().next().value;
            target?.focus();
        }
    }

    private setHoverPath(cell: IcicleCell) {
        this.clearHoverPath();
        for (let current: IcicleCell | null = cell; current; current = current.parent) {
            const element = this.cellElements.get(current.key);
            if (element) {
                element.classList.add("on-path");
                this.hoverPath.push(element);
            }
        }
        this.svg.classed("hovering", true);
    }

    private clearHoverPath() {
        for (const element of this.hoverPath) {
            element.classList.remove("on-path");
        }
        this.hoverPath = [];
        this.svg?.classed("hovering", false);
    }
}
