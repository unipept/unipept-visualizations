# Examples

Every example below is deployed from `main` and can be viewed without checking
anything out: **<https://unipept.github.io/unipept-visualizations/>**.

To run them against your own working copy instead: each page is a standalone
HTML file that imports the library from `../dist/unipept-visualizations.js`.
That file is a build artifact and is not committed, so build it first:

```sh
npm install
npm run build
```

Then serve the repository root over HTTP — the pages use ES modules and
`d3.json()`, so opening them as `file://` URLs will not work:

```sh
npx vite
```

and open one of the pages below, for example
<http://localhost:5173/examples/treeview-taxonomy.html>. `npm run dev` starts
the same server.

| Example | Data |
| --- | --- |
| `treeview-taxonomy.html`, `treemap-taxonomy.html`, `sunburst-taxonomy.html` | A Unipept taxonomic tree |
| `treeview-flare.html`, `treemap-flare.html`, `sunburst-flare.html` | The D3 "flare" package hierarchy |
| `treeview-multi.html`, `treemap-multi.html`, `sunburst-multi.html` | Several visualizations on one page |
| `icicle-taxonomy.html` | A Unipept taxonomic tree, with the ranks as columns |
| `icicle-flare.html` | The D3 "flare" package hierarchy, from top to bottom |
| `icicle-playground.html` | An icicle that follows the width of the page, with controls for its main settings and six data sets, among which the taxa of two peptides |
| `barplot-taxonomy.html` | A stacked barplot |
| `heatmap-random.html` | Randomly generated values |
| `heatmap-clusters.html` | A CSV of pre-clustered values |

## How a page is put together

`index.html` is the gallery; every other page is one example. They share two
files and have no styles or scripts of their own:

- `examples.css` — the whole theme, for the gallery and the example pages
  alike. It is the only place colours, spacing and dark mode are defined.
- `examples.js` — prints each example's own module script into its "Source"
  block, so the code on the page is by construction the code that ran.

An example page is therefore its `<h1>`, a paragraph on what it shows and which
settings it passes, a `<figure class="stage">` for the visualization to render
into, and the module script that builds it.
