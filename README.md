# Unipept Visualizations

[![npm](https://img.shields.io/npm/v/unipept-visualizations)](https://www.npmjs.com/package/unipept-visualizations)
[![CI](https://github.com/unipept/unipept-visualizations/actions/workflows/ci.yml/badge.svg)](https://github.com/unipept/unipept-visualizations/actions/workflows/ci.yml)
[![license](https://img.shields.io/npm/l/unipept-visualizations)](LICENSE.md)

Stand-alone, reusable versions of the visualizations built for [Unipept](https://unipept.ugent.be): a treeview, a treemap, a sunburst, an icicle, a heatmap and a barplot. Written in TypeScript on top of [D3](https://d3js.org) 7 and aimed at rendering large datasets quickly — SVG and plain DOM where that is fast enough, an HTML canvas where it is not.

**[Try them in your browser →](https://unipept.github.io/unipept-visualizations/)**

| | |
| --- | --- |
| ![treeview](examples/treeview-taxonomy.png) | ![sunburst](examples/sunburst-taxonomy.png) |
| ![treemap](examples/treemap-taxonomy.png) | ![barplot](examples/barplot-taxonomy.png) |

![icicle](examples/icicle-taxonomy.png)

![heatmap](examples/heatmap.png)

## Installation

```sh
npm install unipept-visualizations
```

D3 is bundled into the published file, so you do not need to load it separately.

## Usage

Every visualization is a class that renders into an element you give it, and takes an optional settings object:

```js
import { Treeview } from "unipept-visualizations";

new Treeview(document.getElementById("example"), data, {
    width: 900,
    height: 600,
    colorProviderLevels: 3,
});
```

`Treeview`, `Treemap`, `Sunburst` and `Icicle` all take the same hierarchical data — a tree of nodes carrying at least a `count` and a `selfCount`, with `id`, `name` and `children` filled in for you when they are missing:

```js
const data = {
    id: 1,
    name: "root",
    count: 12,
    selfCount: 0,
    children: [
        { id: 2759, name: "Eukaryota", count: 7, selfCount: 2, children: [] },
        { id: 2, name: "Bacteria", count: 5, selfCount: 5 },
    ],
};
```

`Icicle` draws each level of the tree as a column and each node as a cell as tall as its count. By default the level of a node is its depth; `getLevel` and `levelNames` turn the columns into, for example, taxonomic ranks. Children that take less than `groupMinShare` of their parent, or that come after `groupMaxChildren` siblings, are merged into one "other" cell, which opens into a view of its own when clicked. The children of a cell fill it: the part of a count that is in no child takes no room and is given in the tooltip (`enableSelfCells` draws it as a cell instead). Ranks a lineage skips are filled in the colour of the parent. A click (or Enter on a focused cell) zooms in; a click on the first column, Escape or `reset()` zooms back out:

```js
import { Icicle } from "unipept-visualizations";

const ranks = ["superkingdom", "kingdom", "phylum", "class", "order", "family", "genus", "species"];

new Icicle(document.getElementById("example"), data, {
    width: 960,
    height: 400,
    levelNames: ranks,
    getLevel: node => ranks.indexOf(node.data.extra.rank),
    groupMinShare: 0.02,
    rerootCallback: node => console.log("zoomed into", node.name),
});
```

An icicle can follow the size of the element it renders in: with `autoResize: "width"` its width follows the element (which then needs a width of its own, such as a block element), with `"size"` its height does too. `minLevelSize` sets the least width of a column; when not every level fits, the icicle shows the first levels from the root and marks the cells that have more levels below, which come into view by zooming in. `destroy()` stops following the element and removes the icicle:

```js
const icicle = new Icicle(element, data, { autoResize: "width", height: 400, minLevelSize: 120 });
// ...
icicle.destroy();
```

`Barplot` takes an array of bars, each with a label and its items:

```js
import { Barplot } from "unipept-visualizations";

new Barplot(document.getElementById("example"), [
    { label: "Sample 7", items: [{ label: "Blautia obeum", counts: 1 }] },
    { label: "Sample 8", items: [{ label: "Blautia obeum", counts: 4 }] },
]);
```

`Heatmap` takes a matrix and its labels:

```js
import { Heatmap } from "unipept-visualizations";

new Heatmap(document.getElementById("example"), values, rowLabels, columnLabels);
```

Without a bundler, import the package from a CDN as an ES module:

```html
<div id="example"></div>
<script type="module">
    import { Treeview } from "https://cdn.jsdelivr.net/npm/unipept-visualizations/+esm";
    new Treeview(document.getElementById("example"), data);
</script>
```

## Documentation

The settings for each visualization are documented on the [wiki](https://github.com/unipept/unipept-visualizations/wiki). The wiki has no page for the icicle yet: its settings are documented in [`IcicleSettings.ts`](src/visualizations/icicle/IcicleSettings.ts). The [`examples/`](examples) directory has a working page per visualization, and those are what the [live examples](https://unipept.github.io/unipept-visualizations/) are built from.

## Development

```sh
npm install
npm run build      # bundle and type declarations into dist/
npm test           # unit tests plus visual regression tests in a real browser
npm run lint
npm run typecheck
```

`npm run dev` serves the repository so the pages in [`examples/`](examples) can be opened against your working copy; see [examples/README.md](examples/README.md).

The visual regression tests screenshot the visualizations in Chromium and compare against `test/snapshots`. When a change is meant to alter what is drawn, delete the affected snapshot and let the next run record it, then check the new image before committing it.

## Releasing

Bump the version in `package.json`, commit, then push a matching tag:

```sh
git tag v2.2.6
git push origin v2.2.6
```

That runs [`publish.yml`](.github/workflows/publish.yml), which reruns CI, checks the tag against `package.json`, publishes to npm with provenance and creates the GitHub release. A prerelease tag such as `v3.0.0-rc.1` is published under the `next` dist-tag instead of `latest`.

## Citing

If you use this library in published work, please cite [Unipept Visualizations: an interactive visualization library for biological data](https://doi.org/10.1093/bioinformatics/btab590) (*Bioinformatics*, 2021). [`CITATION.cff`](CITATION.cff) has the machine-readable version.

## License

[MIT](LICENSE.md)
