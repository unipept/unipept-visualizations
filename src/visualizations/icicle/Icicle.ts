import * as d3 from "d3";

import IcicleSettings from "./IcicleSettings";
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

type MeasureContext = { font: string, measureText(text: string): { width: number } };

export default class Icicle {
    /**
     * The icicle that follows the size of an element, so that a new icicle on the same element stops the old one from
     * following it.
     */
    private static readonly following: WeakMap<HTMLElement, Icicle> = new WeakMap();

    private readonly settings: IcicleSettings;
    private readonly root: DataNode;
    private readonly layout: IcicleLayout;

    private readonly parents: Map<DataNode, DataNode | undefined> = new Map();
    private readonly levels: Map<DataNode, number | null> = new Map();
    private readonly depths: Map<DataNode, number> = new Map();
    private readonly branches: Map<DataNode, number> = new Map();
    private readonly nodesById: Map<number, DataNode> = new Map();

    private currentRoot: DataNode;
    private view: IcicleView | null = null;
    private rects: Map<string, Rect> = new Map();
    private cellElements: Map<string, SVGGElement> = new Map();
    private hoverPath: SVGGElement[] = [];

    private tooltip!: Tooltip;

    private svg: d3.Selection<SVGSVGElement, unknown, null, undefined>;
    private headerGroup: d3.Selection<SVGGElement, unknown, null, undefined>;
    private cellGroup: d3.Selection<SVGGElement, unknown, null, undefined>;
    private clipRect: d3.Selection<SVGRectElement, unknown, null, undefined>;
    private defs: d3.Selection<SVGDefsElement, unknown, null, undefined>;
    private readonly idPrefix: string = `icicle-${Math.floor(Math.random() * 2 ** 32)}`;
    private readonly hatches: Set<string> = new Set();

    private resizeObserver: ResizeObserver | null = null;
    private pendingSize: { width: number, height: number } | null = null;
    private frameRequest: number | null = null;
    private shownLevels: { visible: number[], all: number[] } = { visible: [], all: [] };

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
            levelOf: (node: DataNode) => this.levels.get(node) ?? null,
            compare: this.settings.sortNodes,
            enableGrouping: this.settings.enableGrouping,
            groupMinShare: this.settings.groupMinShare,
            groupMaxChildren: this.settings.groupMaxChildren,
            otherLabel: this.settings.otherLabel,
            maxLevels: this.settings.levels,
            hideEmptyLevels: this.settings.hideEmptyLevels,
            showSelf: this.settings.enableSelfCells,
            showBridges: this.settings.enableBridgeCells
        });

        this.currentRoot = this.root;

        Icicle.following.get(this.element)?.stopFollowing();
        HostUtilities.clear(this.element, this.settings.tooltipContainer);

        this.svg = d3.select(this.element)
            .append("svg")
            .attr("version", "1.1")
            .attr("xmlns", "http://www.w3.org/2000/svg")
            .style("font-family", this.settings.fontFamily);
        this.setSvgSize();

        this.defs = this.svg.append("defs");

        // Cells that move out of view during a zoom are cut off at the border of the room for the cells, so that they
        // do not cover the headers.
        const clipId = `${this.idPrefix}-clip`;
        this.clipRect = this.defs.append("clipPath").attr("id", clipId).append("rect");

        this.headerGroup = this.svg.append("g").attr("class", "headers");
        this.cellGroup = this.svg.append("g").attr("class", "cells").attr("clip-path", `url(#${clipId})`);

        this.adoptHostSize();
        this.render(this.root, true, false);
        this.followHost();
    }

    /**
     * The levels the current view shows, and the levels it has when every level is shown, both in ascending order.
     */
    public visibleLevels(): { visible: number[], all: number[] } {
        return { visible: this.shownLevels.visible.slice(), all: this.shownLevels.all.slice() };
    }

    /**
     * Stops following the size of the element (see `autoResize`) and removes what the icicle drew from it, including
     * a tooltip it shows. The icicle cannot be used after this.
     */
    public destroy() {
        this.stopFollowing();
        HostUtilities.clear(this.element, this.settings.tooltipContainer);
    }

    /**
     * Reset the current view of the visualization. The root of the data becomes the root of the visualization again.
     */
    public reset() {
        this.render(this.root, false);
    }

    /**
     * Change the root of the visualization to the node with a given ID. Note that the reroot will only be executed if
     * a node with the given ID exists. If no node was found, nothing happens.
     *
     * @param nodeId ID of the node that should now become the new root of the tree.
     * @param triggerCallback Should the `rerootCallback` be triggered for this node?
     */
    public reroot(nodeId: number, triggerCallback: boolean = true) {
        const node = this.nodesById.get(nodeId);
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

    /**
     * Takes over the size of the element before the first render, as far as `autoResize` asks for it.
     */
    private adoptHostSize() {
        if (this.settings.autoResize === "off") {
            return;
        }
        const size = this.hostSize();
        if (size) {
            this.applySize(size.width, size.height, false);
        }
    }

    /**
     * Starts following the size of the element, where the browser can tell when it changes.
     */
    private followHost() {
        if (this.settings.autoResize === "off" || typeof ResizeObserver === "undefined") {
            return;
        }

        this.resizeObserver = new ResizeObserver((entries: ResizeObserverEntry[]) => {
            // An element that left the document is not coming back for this icicle.
            if (!this.element.isConnected) {
                this.stopFollowing();
                return;
            }
            const box = entries[entries.length - 1].contentRect;
            if (box.width <= 0) {
                return;
            }
            this.pendingSize = { width: box.width, height: box.height };
            this.scheduleResize();
        });
        this.resizeObserver.observe(this.element);
        Icicle.following.set(this.element, this);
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
            if (size) {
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
        if (Icicle.following.get(this.element) === this) {
            Icicle.following.delete(this.element);
        }
    }

    /**
     * Applies a size of the element to the settings, as far as `autoResize` asks for it, and renders again when that
     * changes the size of the icicle.
     */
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

    private fillOptions(options: any = undefined): IcicleSettings {
        const output = new IcicleSettings();
        return Object.assign(output, options);
    }

    private initCss() {
        const elementClass = this.settings.className;

        StyleUtilities.applyStyle(this.element, elementClass, `
            .${elementClass} svg {
                display: block;
            }
            .${elementClass} .cell {
                cursor: pointer;
            }
            .${elementClass} .cell text {
                pointer-events: none;
            }
            .${elementClass} .cell > rect {
                transition: fill-opacity .15s;
            }
            .${elementClass} svg.hovering .cell:not(.on-path) > rect {
                fill-opacity: .45;
            }
            .${elementClass} .cell:focus {
                outline: none;
            }
            .${elementClass} .cell:focus-visible > rect {
                stroke: #1a73e8 !important;
                stroke-width: 2px !important;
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
     * Records the parent, depth, level and branch of every node of the data, and makes the nodes findable by id.
     */
    private indexHierarchy() {
        const hierarchy = d3.hierarchy<DataNode>(this.root);

        // Sorted the same way as the cells, so that the order of the branch colors follows the order of the cells.
        const branchOrder = this.root.children.slice().sort(this.settings.sortNodes);

        // `descendants` lists every parent before its children, which the clamping of levels below relies on.
        for (const node of hierarchy.descendants()) {
            const data = node.data;
            this.parents.set(data, node.parent?.data);
            this.depths.set(data, node.depth);

            if (!this.nodesById.has(data.id)) {
                this.nodesById.set(data.id, data);
            }

            if (node.depth === 1) {
                this.branches.set(data, branchOrder.indexOf(data));
            } else if (node.depth > 1) {
                this.branches.set(data, this.branches.get(node.parent!.data)!);
            }

            const requested = this.settings.getLevel(node);
            if (!Number.isFinite(requested) || requested < 0) {
                this.levels.set(data, null);
            } else {
                let ancestorLevel: number | null = null;
                let ancestor = node.parent;
                while (ancestor && ancestorLevel === null) {
                    ancestorLevel = this.levels.get(ancestor.data) ?? null;
                    ancestor = ancestor.parent;
                }
                this.levels.set(data, ancestorLevel === null ? requested : Math.max(requested, ancestorLevel + 1));
            }
        }
    }

    private initMeasureContext() {
        try {
            if (typeof OffscreenCanvas !== "undefined") {
                this.measureContext = new OffscreenCanvas(1, 1).getContext("2d");
            } else {
                this.measureContext = this.element.ownerDocument.createElement("canvas").getContext("2d");
            }
        } catch (_e) {
            this.measureContext = null;
        }
    }

    private textWidth(text: string, fontSize: number): number {
        const font = `${fontSize}px ${this.settings.fontFamily}`;
        const key = `${font}\n${text}`;

        let width = this.textWidths.get(key);
        if (width === undefined) {
            if (this.measureContext) {
                this.measureContext.font = font;
                width = this.measureContext.measureText(text).width;
            } else {
                width = text.length * fontSize * 0.6;
            }
            this.textWidths.set(key, width);
        }

        return width;
    }

    /**
     * Shortens a text with an ellipsis until it fits in the given width. Returns an empty string when fewer than
     * three characters of a shortened text would fit.
     */
    private fitText(text: string, maxWidth: number, fontSize: number): string {
        if (maxWidth <= 0) {
            return "";
        }

        if (this.textWidth(text, fontSize) <= maxWidth) {
            return text;
        }

        let low = 0;
        let high = text.length - 1;
        while (low < high) {
            const middle = Math.ceil((low + high) / 2);
            if (this.textWidth(text.slice(0, middle).trimEnd() + "…", fontSize) <= maxWidth) {
                low = middle;
            } else {
                high = middle - 1;
            }
        }

        return low < 3 ? "" : text.slice(0, low).trimEnd() + "…";
    }

    private horizontal(): boolean {
        return this.settings.orientation !== "vertical";
    }

    private showsHeaders(view: IcicleView): boolean {
        return this.settings.enableLevelHeaders && view.levels.some(level => !!this.settings.levelNames[level]);
    }

    /**
     * The room the cells are drawn in, split into the level axis and the count axis.
     */
    private frame(view: IcicleView) {
        const p = this.settings.padding;
        const header = this.showsHeaders(view) ? this.settings.headerSize : 0;

        if (this.horizontal()) {
            return {
                levelStart: p.left,
                levelEnd: this.settings.width - p.right,
                countStart: p.top + header,
                countEnd: this.settings.height - p.bottom,
                headerStart: p.top
            };
        }

        return {
            levelStart: p.top,
            levelEnd: this.settings.height - p.bottom,
            countStart: p.left + header,
            countEnd: this.settings.width - p.right,
            headerStart: p.left
        };
    }

    /**
     * The relative size of each level of the view along the level axis.
     */
    private levelWeights(view: IcicleView, countLength: number): number[] {
        const weights = this.settings.levelWeights;

        if (typeof weights === "function") {
            return view.levels.map(level => Math.max(0, weights(level)));
        }

        if (weights !== "labels" || !this.horizontal()) {
            return view.levels.map(() => 1);
        }

        const minWidth = 4 * this.settings.fontSize;
        const maxWidth = 20 * this.settings.fontSize;
        const widest: Map<number, number> = new Map(view.levels.map(level => [level, minWidth]));

        for (const cell of view.cells) {
            if ((cell.to - cell.from) * countLength >= this.settings.fontSize + 2) {
                const width = this.textWidth(this.settings.getLabel(cell.node), this.settings.fontSize) +
                    2 * this.settings.labelPadding;
                widest.set(cell.startLevel, Math.min(maxWidth, Math.max(widest.get(cell.startLevel)!, width)));
            }
        }

        return view.levels.map(level => widest.get(level)!);
    }

    /**
     * The least room each level needs along the level axis: the minimum level size, and in the horizontal orientation
     * the room its header needs while headers are shown.
     */
    private columnMinimums(levels: number[]): number[] {
        const s = this.settings;
        const headers = this.horizontal() && s.enableLevelHeaders && levels.some(level => !!s.levelNames[level]);
        return levels.map(level => {
            const name = headers ? s.levelNames[level] || "" : "";
            const text = s.headerUppercase ? name.toUpperCase() : name;
            const header = name ? this.textWidth(text, s.headerFontSize) + 2 * s.labelPadding + s.cellGap + 1 : 0;
            return Math.max(header, s.minLevelSize);
        });
    }

    /**
     * Divides the level axis over the levels by their weights, but gives each column at least its minimum (see
     * `columnMinimums`), as long as the minimums fit together.
     */
    private columnSizes(levels: number[], weights: number[], length: number): number[] {
        const totalWeight = weights.reduce((a, b) => a + b, 0) || 1;
        const proportional = weights.map(w => length * w / totalWeight);
        const minimums = this.columnMinimums(levels);

        if (minimums.reduce((a, b) => a + b, 0) > length + 1e-9) {
            return proportional;
        }

        // Columns below their minimum are set to it, and the others share what is left by their weights, until no
        // column is below its minimum.
        const fixed = new Set<number>();
        for (;;) {
            const fixedLength = Array.from(fixed).reduce((total, i) => total + minimums[i], 0);
            const freeWeight = weights.reduce((total, w, i) => fixed.has(i) ? total : total + w, 0) || 1;
            const sizes = weights.map((w, i) => fixed.has(i) ? minimums[i] : (length - fixedLength) * w / freeWeight);
            const below = sizes.findIndex((size, i) => !fixed.has(i) && size < minimums[i] - 1e-9);
            if (below === -1) {
                return sizes;
            }
            sizes.forEach((size, i) => {
                if (!fixed.has(i) && size < minimums[i] - 1e-9) {
                    fixed.add(i);
                }
            });
        }
    }

    /**
     * Computes the rectangle of every cell of a view (without the gap between cells), and the place of each level.
     */
    private computeRects(view: IcicleView): { rects: Map<string, Rect>, columns: Map<number, [number, number]> } {
        const frame = this.frame(view);
        const countLength = Math.max(0, frame.countEnd - frame.countStart);
        const levelLength = Math.max(0, frame.levelEnd - frame.levelStart);

        const sizes = this.columnSizes(view.levels, this.levelWeights(view, countLength), levelLength);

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

            const countFrom = frame.countStart + cell.from * countLength;
            const countTo = frame.countStart + cell.to * countLength;

            rects.set(cell.key, this.horizontal()
                ? { x: levelFrom, y: countFrom, width: levelTo - levelFrom, height: countTo - countFrom }
                : { x: countFrom, y: levelFrom, width: countTo - countFrom, height: levelTo - levelFrom });
        }

        return { rects, columns };
    }

    /**
     * Returns the mapping from the rectangles of the new view onto the old view, based on a cell that both views
     * draw: the new root when zooming in, the old root when zooming out. Null when the views share no such cell.
     */
    private viewMapping(
        oldView: IcicleView | null,
        oldRects: Map<string, Rect>,
        newView: IcicleView,
        newRects: Map<string, Rect>
    ): ViewMapping | null {
        if (!oldView) {
            return null;
        }

        const anchors = [newView.rootKey, oldView.rootKey];
        for (const key of anchors) {
            const before = oldRects.get(key);
            const after = newRects.get(key);
            if (before && after && after.width > 0 && after.height > 0) {
                const sx = before.width / after.width;
                const sy = before.height / after.height;
                return { sx, tx: before.x - sx * after.x, sy, ty: before.y - sy * after.y };
            }
        }

        return null;
    }

    private static mapRect(rect: Rect, m: ViewMapping): Rect {
        return { x: m.sx * rect.x + m.tx, y: m.sy * rect.y + m.ty, width: m.sx * rect.width, height: m.sy * rect.height };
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
     * The drawn rectangle of a cell: the rectangle with half the gap taken off each side.
     */
    private inset(rect: Rect): Rect {
        // On each axis, a cell gives up at most a quarter of its size on either side, so that a gap never hides a thin
        // cell: it keeps at least half its size.
        const halfX = Math.min(this.settings.cellGap / 2, Math.max(0, rect.width) / 4);
        const halfY = Math.min(this.settings.cellGap / 2, Math.max(0, rect.height) / 4);
        return {
            x: rect.x + halfX,
            y: rect.y + halfY,
            width: Math.max(0, rect.width - 2 * halfX),
            height: Math.max(0, rect.height - 2 * halfY)
        };
    }

    /**
     * The parent of a node: the parent in the data, or for a node made for a group, the parent of the grouped nodes.
     */
    private parentOf(node: DataNode): DataNode | undefined {
        return this.layout.groupParentOf(node) ?? this.parents.get(node);
    }

    /**
     * The fill color of a "node" or "other" cell.
     */
    private nodeFill(node: DataNode, other: boolean): string {
        const s = this.settings;
        // A group takes its branch and depth from the nodes it holds.
        const reference = other ? node.children[0] : node;
        const branch = this.branches.get(reference) ?? -1;
        const depth = this.depths.get(reference) ?? 0;

        let color: string;
        if (other) {
            color = s.colorOther;
        } else if (branch < 0 || s.colorPalette.length === 0) {
            color = s.colorRoot;
        } else {
            const lighten = Math.max(0, Math.min(s.colorLightening * (0.35 + 0.1 * (depth - 1)), 0.85));
            const base = s.colorPalette[branch % s.colorPalette.length];
            color = d3.rgb(d3.interpolateLab(base, "#fff")(lighten)).formatHex();
        }

        color = s.getColor(node, branch, depth, color);

        if (s.highlightColor && s.isHighlighted(node)) {
            return s.highlightColor;
        }
        return color;
    }

    /**
     * The color a cell is drawn in. "self" and "bridge" cells take the color of the cell they belong to.
     */
    private colorOf(cell: IcicleCell): string {
        if (cell.kind === "self" || cell.kind === "bridge") {
            return cell.parent ? this.colorOf(cell.parent) : this.settings.colorRoot;
        }
        return this.nodeFill(cell.node, cell.kind === "other");
    }

    /**
     * The fill of a cell: its color, or for a "self" cell a hatch pattern in the color of the cell it belongs to.
     */
    private fillOf(cell: IcicleCell): string {
        const color = this.colorOf(cell);
        return cell.kind === "self" ? `url(#${this.hatch(color)})` : color;
    }

    /**
     * Returns the id of a hatch pattern in the given color, and makes the pattern if it does not exist yet.
     */
    private hatch(color: string): string {
        const hex = d3.rgb(color).formatHex().slice(1);
        const id = `${this.idPrefix}-hatch-${hex}`;

        if (!this.hatches.has(id)) {
            this.hatches.add(id);
            const pattern = this.defs.append("pattern")
                .attr("id", id)
                .attr("patternUnits", "userSpaceOnUse")
                .attr("width", 6)
                .attr("height", 6)
                .attr("patternTransform", "rotate(45)");
            pattern.append("rect")
                .attr("width", 6)
                .attr("height", 6)
                .attr("fill", d3.rgb(d3.interpolateLab(color, "#fff")(0.55)).formatHex());
            pattern.append("line")
                .attr("x1", 0)
                .attr("y1", 0)
                .attr("x2", 0)
                .attr("y2", 6)
                .attr("stroke", color)
                .attr("stroke-width", 2);
        }

        return id;
    }

    /**
     * The corner radius of a drawn rectangle: at most a quarter of its shorter side, and 0 below 4 pixels.
     */
    private radiusOf(rect: Rect): number {
        const side = Math.min(rect.width, rect.height);
        return side < 4 ? 0 : Math.min(this.settings.cornerRadius, side / 4);
    }

    /**
     * Does the cell get the mark for a group that is drawn smaller than its share? Only when the cell has room for it.
     */
    private hasScaleMark(cell: IcicleCell, rect: Rect): boolean {
        if (!this.settings.enableScaleMarks || cell.kind !== "other" || cell.scale >= 1 - 1e-9) {
            return false;
        }
        return this.horizontal()
            ? rect.height >= 10 && rect.width >= 30
            : rect.width >= 17 && rect.height >= 3 * this.settings.fontSize;
    }

    /**
     * Where the mark for a group drawn smaller than its share goes: at the end of the label line in the horizontal
     * orientation, and centred at the bottom of the cell in the vertical one, where cells are narrow.
     */
    private markPosition(rect: Rect): string {
        const s = this.settings;
        if (this.horizontal()) {
            const x = rect.x + rect.width - s.labelPadding - 14;
            const y = rect.y + Math.min(s.labelPadding + s.fontSize * 0.45, rect.height / 2);
            return `translate(${x},${y})`;
        }
        const x = rect.x + (rect.width - 14) / 2;
        const y = rect.y + rect.height - Math.max(5, s.labelPadding);
        return `translate(${x},${y})`;
    }

    /**
     * Does the cell get the marker for hidden levels? Only when the cell has room for it.
     */
    private hasLevelMarker(cell: IcicleCell, rect: Rect): boolean {
        return this.settings.enableLevelMarkers && cell.hiddenLevels && rect.width >= 12 && rect.height >= 10;
    }

    /**
     * Where the marker for hidden levels goes: at the far edge of the cell, on the label line in the horizontal
     * orientation and centred at the bottom in the vertical one, pointing towards the hidden levels.
     */
    private levelMarkerPosition(rect: Rect): string {
        const s = this.settings;
        if (this.horizontal()) {
            const x = rect.x + rect.width - Math.min(s.labelPadding, rect.width / 4) - 2;
            const y = rect.y + Math.min(s.labelPadding + s.fontSize * 0.45, rect.height / 2);
            return `translate(${x},${y}) rotate(0)`;
        }
        const x = rect.x + rect.width / 2;
        const y = rect.y + rect.height - Math.min(s.labelPadding, rect.height / 4) - 2;
        return `translate(${x},${y}) rotate(90)`;
    }

    /**
     * Returns the two label lines of a cell and where they go, for the given drawn rectangle.
     */
    private labelsFor(cell: IcicleCell, rect: Rect) {
        const s = this.settings;
        const lines = { name: "", secondary: "", x: rect.x + s.labelPadding, nameY: 0, secondaryY: 0 };

        if (!s.enableLabels || cell.kind === "self" || cell.kind === "bridge" || rect.height < s.fontSize + 2) {
            return lines;
        }

        // The mark of a group that is not to scale takes the end of the first line.
        const markRoom = this.horizontal() && this.hasScaleMark(cell, rect) ? 20 : 0;
        const markerRoom = this.horizontal() && this.hasLevelMarker(cell, rect) ? 8 : 0;
        const room = rect.width - 2 * s.labelPadding - markRoom - markerRoom;
        lines.name = this.fitText(s.getLabel(cell.node), room, s.fontSize);

        const top = rect.y + Math.min(s.labelPadding, (rect.height - s.fontSize) / 2);
        lines.nameY = top + s.fontSize * 0.8;

        const secondaryRoom = s.fontSize + s.secondaryFontSize + 2 + 2 * s.labelPadding;
        if (lines.name && s.enableSecondaryLabels && rect.height >= secondaryRoom) {
            lines.secondary = this.fitText(s.getSecondaryLabel(cell.node), room, s.secondaryFontSize);
            lines.secondaryY = lines.nameY + 2 + s.secondaryFontSize;
        }

        return lines;
    }

    private render(root: DataNode, triggerCallback: boolean = true, animate: boolean = true) {
        this.currentRoot = root;
        this.clearHoverPath();

        const s = this.settings;

        // The minimum cell size depends on the length of the count axis, which depends on whether the view has
        // headers. Computing the view without a minimum first settles that question.
        const unbounded = this.layout.compute(root);
        const frame = this.frame(unbounded);
        const countLength = Math.max(1, frame.countEnd - frame.countStart);
        const minExtent = s.minCellSize / countLength;
        const minNodeExtent = s.minNodeSize / countLength;
        const full = s.minCellSize > 0 || s.minNodeSize > 0
            ? this.layout.compute(root, minExtent, minNodeExtent)
            : unbounded;

        // Only as many levels as fit at the minimum level size, starting at the level of the root.
        const fitting = this.fittingLevels(full);
        const view = fitting < full.levels.length
            ? this.layout.compute(root, minExtent, minNodeExtent, full.levels[fitting - 1])
            : full;
        this.shownLevels = { visible: view.levels.slice(), all: full.levels.slice() };

        const { rects, columns } = this.computeRects(view);
        const mapping = animate ? this.viewMapping(this.view, this.rects, view, rects) : null;
        const oldRects = this.rects;

        this.view = view;
        this.rects = rects;

        const duration = animate ? s.animationDuration : 0;
        const ease = Transition.easeInEaseOutCubic;

        this.renderHeaders(view, columns, duration);
        this.setClip(view);

        const textColor = (cell: IcicleCell) => ColorUtils.getReadableColorFor(this.colorOf(cell));
        const focusable = (cell: IcicleCell) => cell.kind === "node" || cell.kind === "other";

        const cells = this.cellGroup.selectAll<SVGGElement, IcicleCell>("g.cell")
            .data(view.cells, (d: IcicleCell) => d.key);

        const entering = cells.enter()
            .append("g")
            .attr("class", "cell")
            .on("click", (event: MouseEvent, d: IcicleCell) => this.click(d))
            .on("keydown", (event: KeyboardEvent, d: IcicleCell) => this.keydown(event, d))
            .on("contextmenu", (event: MouseEvent) => {
                event.preventDefault();
                if (s.enableRerootOnClick) {
                    this.zoomOut();
                }
            })
            .on("mouseover", (event: MouseEvent, d: IcicleCell) => {
                this.setHoverPath(d);
                s.mouseIn(d.node, { x: event.clientX, y: event.clientY });
                this.tooltipIn(event, d);
            })
            .on("mousemove", (event: MouseEvent, d: IcicleCell) => {
                s.mouseMove(d.node, { x: event.clientX, y: event.clientY });
                this.tooltipMove(event);
            })
            .on("mouseout", (event: MouseEvent, d: IcicleCell) => {
                this.clearHoverPath();
                s.mouseOut(d.node);
                this.tooltipOut();
            });

        entering.append("rect");
        entering.append("text").attr("class", "label");
        entering.append("text").attr("class", "secondary-label");
        entering.append("path")
            .attr("class", "scale-mark")
            .attr("d", `M0,0 l2.5,-3 l3,6 l3,-6 l3,6 l2.5,-3`)
            .style("fill", "none")
            .style("stroke-width", 1.5)
            .style("stroke-linejoin", "round")
            .style("opacity", 0);
        entering.append("path")
            .attr("class", "level-marker")
            .attr("d", "M-2,-4 L2,0 L-2,4")
            .style("fill", "none")
            .style("stroke-width", 1.5)
            .style("stroke-linecap", "round")
            .style("stroke-linejoin", "round")
            .style("opacity", 0);

        // Cells that enter start where they were in the previous view, or fade in when there is no such place.
        entering.each((d: IcicleCell, i: number, groups: ArrayLike<SVGGElement>) => {
            const start = this.inset(mapping ? Icicle.mapRect(rects.get(d.key)!, mapping) : rects.get(d.key)!);
            const g = d3.select(groups[i]).style("opacity", mapping || duration === 0 ? 1 : 0);
            g.select("rect")
                .attr("x", start.x)
                .attr("y", start.y)
                .attr("width", start.width)
                .attr("height", start.height)
                .attr("rx", this.radiusOf(start))
                .attr("ry", this.radiusOf(start));
            g.selectAll("text").style("opacity", 0);
        });

        const merged = entering.merge(cells);
        merged.attr("class", (d: IcicleCell) => `cell ${d.kind}`)
            .attr("tabindex", (d: IcicleCell) => focusable(d) ? 0 : null)
            .attr("role", (d: IcicleCell) => focusable(d) ? "button" : null)
            .attr("aria-label", (d: IcicleCell) => focusable(d)
                ? `${s.getLabel(d.node)}, ${s.getSecondaryLabel(d.node)}${d.hiddenLevels ? ", more levels below" : ""}`
                : null);

        merged.select("rect")
            .style("fill", (d: IcicleCell) => this.fillOf(d))
            .style("stroke", (d: IcicleCell) => s.isHighlighted(d.node) ? s.highlightStrokeColor : "none")
            .style("stroke-width", (d: IcicleCell) => s.isHighlighted(d.node) ? s.highlightStrokeWidth : 0);

        const t = merged.transition("zoom").duration(duration).ease(ease);
        t.style("opacity", 1);

        t.select("rect")
            .attr("x", (d: IcicleCell) => this.inset(rects.get(d.key)!).x)
            .attr("y", (d: IcicleCell) => this.inset(rects.get(d.key)!).y)
            .attr("width", (d: IcicleCell) => this.inset(rects.get(d.key)!).width)
            .attr("height", (d: IcicleCell) => this.inset(rects.get(d.key)!).height)
            .attr("rx", (d: IcicleCell) => this.radiusOf(this.inset(rects.get(d.key)!)))
            .attr("ry", (d: IcicleCell) => this.radiusOf(this.inset(rects.get(d.key)!)));

        merged.each((d: IcicleCell, i: number, groups: ArrayLike<SVGGElement>) => {
            const g = d3.select(groups[i]);
            const lines = this.labelsFor(d, this.inset(rects.get(d.key)!));
            const color = textColor(d);

            const update = (selector: string, text: string, y: number, fontSize: number) => {
                const label = g.select<SVGTextElement>(selector);
                const changed = label.text() !== text;

                label.style("fill", color)
                    .style("font-size", fontSize + "px");

                if (changed) {
                    // A label that changes is only shown once its cell has reached its new size.
                    label.interrupt("fade").style("opacity", 0).text(text);
                }

                label.transition("zoom").duration(duration).ease(ease)
                    .attr("x", lines.x)
                    .attr("y", y);

                if (changed || label.style("opacity") !== "1") {
                    label.transition("fade")
                        .delay(duration)
                        .duration(duration === 0 ? 0 : 150)
                        .style("opacity", text ? 1 : 0);
                }
            };

            update("text.label", lines.name, lines.nameY, s.fontSize);
            update("text.secondary-label", lines.secondary, lines.secondaryY, s.secondaryFontSize);

            const rect = this.inset(rects.get(d.key)!);
            const mark = g.select<SVGPathElement>("path.scale-mark").style("stroke", s.scaleMarkColor);
            const position = this.markPosition(rect);
            if (this.hasScaleMark(d, rect)) {
                if (mark.attr("transform") === null) {
                    mark.attr("transform", position);
                }
                mark.transition("zoom").duration(duration).ease(ease).attr("transform", position);
                mark.transition("fade").delay(duration).duration(duration === 0 ? 0 : 150).style("opacity", 1);
            } else {
                mark.interrupt("fade").style("opacity", 0);
            }

            const marker = g.select<SVGPathElement>("path.level-marker").style("stroke", s.levelMarkerColor ?? color);
            const markerPosition = this.levelMarkerPosition(rect);
            if (this.hasLevelMarker(d, rect)) {
                if (marker.attr("transform") === null) {
                    marker.attr("transform", markerPosition);
                }
                marker.transition("zoom").duration(duration).ease(ease).attr("transform", markerPosition);
                marker.transition("fade").delay(duration).duration(duration === 0 ? 0 : 150).style("opacity", 0.75);
            } else {
                marker.interrupt("fade").style("opacity", 0);
            }
        });

        // Cells that leave move to where they would be in the new view, or fade out when there is no such place.
        const leaving = cells.exit<IcicleCell>()
            .attr("class", "cell-exit")
            .style("pointer-events", "none");
        leaving.selectAll("text, path.scale-mark, path.level-marker").style("opacity", 0);
        leaving.transition("zoom").duration(duration).ease(ease)
            .style("opacity", mapping ? 1 : 0)
            .remove()
            .select("rect")
            .attr("x", (d: IcicleCell) => this.leavingRect(d, oldRects, mapping).x)
            .attr("y", (d: IcicleCell) => this.leavingRect(d, oldRects, mapping).y)
            .attr("width", (d: IcicleCell) => this.leavingRect(d, oldRects, mapping).width)
            .attr("height", (d: IcicleCell) => this.leavingRect(d, oldRects, mapping).height)
            .attr("rx", (d: IcicleCell) => this.radiusOf(this.leavingRect(d, oldRects, mapping)))
            .attr("ry", (d: IcicleCell) => this.radiusOf(this.leavingRect(d, oldRects, mapping)));

        this.cellElements = new Map();
        merged.order().each((d: IcicleCell, i: number, groups: ArrayLike<SVGGElement>) => {
            this.cellElements.set(d.key, groups[i]);
        });

        if (triggerCallback) {
            s.rerootCallback(root);
        }
        s.visibleLevelsCallback(this.shownLevels.visible.slice(), this.shownLevels.all.slice());
    }

    /**
     * The number of levels of a view that fit: the most first levels whose minimums (see `columnMinimums`) fit
     * together, and at least two when the view has two.
     */
    private fittingLevels(view: IcicleView): number {
        const s = this.settings;
        const count = view.levels.length;
        if (s.minLevelSize <= 0 || count <= 1) {
            return count;
        }

        const frame = this.frame(view);
        const levelLength = Math.max(0, frame.levelEnd - frame.levelStart);

        for (let shown = count; shown > 2; shown--) {
            const needed = this.columnMinimums(view.levels.slice(0, shown)).reduce((a, b) => a + b, 0);
            if (needed <= levelLength + 1e-9) {
                return shown;
            }
        }
        return 2;
    }

    private setClip(view: IcicleView) {
        const frame = this.frame(view);
        const [levelLength, countLength] = [frame.levelEnd - frame.levelStart, frame.countEnd - frame.countStart];

        if (this.horizontal()) {
            this.clipRect.attr("x", frame.levelStart).attr("y", frame.countStart)
                .attr("width", Math.max(0, levelLength)).attr("height", Math.max(0, countLength));
        } else {
            this.clipRect.attr("x", frame.countStart).attr("y", frame.levelStart)
                .attr("width", Math.max(0, countLength)).attr("height", Math.max(0, levelLength));
        }
    }

    private leavingRect(d: IcicleCell, oldRects: Map<string, Rect>, mapping: ViewMapping | null): Rect {
        const old = oldRects.get(d.key);
        if (!old) {
            return { x: 0, y: 0, width: 0, height: 0 };
        }
        return this.inset(mapping ? Icicle.invertRect(old, mapping) : old);
    }

    private renderHeaders(view: IcicleView, columns: Map<number, [number, number]>, duration: number) {
        const s = this.settings;
        const frame = this.frame(view);
        const data = this.showsHeaders(view) ? view.levels.filter(level => !!s.levelNames[level]) : [];
        const ease = Transition.easeInEaseOutCubic;

        const headers = this.headerGroup.selectAll<SVGGElement, number>("g.header")
            .data(data, (level: number) => String(level));

        headers.exit().remove();

        const entering = headers.enter()
            .append("g")
            .attr("class", "header")
            .style("opacity", 0);
        entering.append("rect");
        entering.append("text");

        const merged = entering.merge(headers);

        // Names in capitals are wider. They are only used when every header of the view fits in full that way, so
        // that the headers of one view share their case.
        const half = s.cellGap / 2;
        const roomFor = (level: number) => {
            const [start, end] = columns.get(level)!;
            return Math.max(0, end - start - s.cellGap) - 2 * s.labelPadding;
        };
        const upper = s.headerUppercase && data.every(level =>
            this.textWidth(s.levelNames[level].toUpperCase(), s.headerFontSize) <= roomFor(level));

        merged.each((level: number, i: number, groups: ArrayLike<SVGGElement>) => {
            const [start, end] = columns.get(level)!;
            const isNew = entering.nodes().includes(groups[i]);
            const g = d3.select(groups[i]);

            // The tab spans the column (or row) with the same gap as the cells, and leaves that gap free towards
            // the cells as well.
            const thickness = Math.max(0, s.headerSize - s.cellGap);
            const along = { from: start + half, size: Math.max(0, end - start - s.cellGap) };
            const tab: Rect = this.horizontal()
                ? { x: along.from, y: frame.headerStart + half, width: along.size, height: thickness }
                : { x: frame.headerStart + half, y: along.from, width: thickness, height: along.size };

            const name = s.levelNames[level] || "";
            const text = upper ? name.toUpperCase() : this.fitText(name, roomFor(level), s.headerFontSize);
            const middle = frame.headerStart + half + (thickness + s.headerFontSize * 0.7) / 2;

            // Rotated a quarter turn in the vertical orientation, so that the header reads along its row from the
            // bottom up.
            const transform = this.horizontal()
                ? `translate(${start + half + s.labelPadding},${middle})`
                : `translate(${middle},${end - half - s.labelPadding}) rotate(-90)`;

            const label = g.select("text")
                .text(text)
                .style("fill", s.headerColor)
                .style("font-size", s.headerFontSize + "px")
                .style("font-weight", s.headerFontWeight)
                .style("letter-spacing", upper ? ".06em" : "normal");

            const background = g.select("rect")
                .style("fill", s.headerBackground ?? "none")
                .attr("rx", this.radiusOf(tab))
                .attr("ry", this.radiusOf(tab));

            if (isNew) {
                // A header that enters appears once the cells have reached their new place.
                label.attr("transform", transform);
                background.attr("x", tab.x).attr("y", tab.y).attr("width", tab.width).attr("height", tab.height);
                g.transition("zoom").delay(duration).duration(duration === 0 ? 0 : 150).style("opacity", 1);
            } else {
                label.transition("zoom").duration(duration).ease(ease).attr("transform", transform);
                background.transition("zoom").duration(duration).ease(ease)
                    .attr("x", tab.x).attr("y", tab.y).attr("width", tab.width).attr("height", tab.height);
                g.transition("fade").duration(duration).style("opacity", 1);
            }
        });
    }

    private click(cell: IcicleCell) {
        // "self" and "bridge" cells are part of the cell they belong to.
        const target = cell.kind === "self" || cell.kind === "bridge" ? cell.parent : cell;
        if (!target) {
            return;
        }

        this.settings.clickCallback(target.node);

        if (!this.settings.enableRerootOnClick) {
            return;
        }

        if (target.node === this.currentRoot) {
            this.zoomOut();
        } else if (target.kind !== "other" || this.settings.enableExpandOther) {
            this.render(target.node);
        }
    }

    /**
     * Makes the parent of the current root the root, if it has one.
     */
    private zoomOut() {
        const parent = this.parentOf(this.currentRoot);
        if (parent) {
            this.render(parent);
        }
    }

    private keydown(event: KeyboardEvent, cell: IcicleCell) {
        if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            this.click(cell);
        } else if ((event.key === "Escape" || event.key === "Backspace") && this.settings.enableRerootOnClick) {
            event.preventDefault();
            this.zoomOut();
        }
    }

    private setHoverPath(cell: IcicleCell) {
        this.clearHoverPath();

        let current: IcicleCell | null = cell;
        while (current) {
            const element = this.cellElements.get(current.key);
            if (element) {
                element.classList.add("on-path");
                this.hoverPath.push(element);
            }
            current = current.parent;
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

    private tooltipIn(event: MouseEvent, d: IcicleCell) {
        if (this.settings.enableTooltips && this.tooltip) {
            this.tooltip.show(event, this.settings.getTooltip(d.node, { hiddenLevels: d.hiddenLevels }));
        }
    }

    private tooltipMove(event: MouseEvent) {
        if (this.settings.enableTooltips && this.tooltip) {
            this.tooltip.move(event);
        }
    }

    private tooltipOut() {
        if (this.settings.enableTooltips && this.tooltip) {
            this.tooltip.hide();
        }
    }
}
