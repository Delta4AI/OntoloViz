import { describe, expect, it } from "vitest";

import { buildStandaloneHtml } from "@/lib/export/html";
import { layoutToSvg } from "@/lib/export/svg";
import {
  EXPORT_THEME_DEFAULT,
  PUBLICATION_LIGHT_THEME,
  type ExportTheme,
} from "@/lib/export/theme";
import { ontologyToTsv } from "@/lib/export/tsv";
import { layoutSunburst } from "@/lib/ontology/layout";
import { parseTsv } from "@/lib/ontology/parse";
import type { Node, Ontology, Subtree } from "@/lib/ontology/types";

function mkNode(id: string, parent: string, level: number, count: number): Node {
  return {
    id,
    parent,
    label: `Label of ${id}`,
    description: "",
    comment: "",
    count,
    color: "#C33D35",
    level,
    meshId: "",
    synthetic: false,
  };
}

function makeSubtree(): Subtree {
  const nodes = new Map<string, Node>();
  nodes.set("A", mkNode("A", "", 0, 0));
  nodes.set("A.B", mkNode("A.B", "A", 1, 10));
  nodes.set("A.B.1", mkNode("A.B.1", "A.B", 2, 7));
  nodes.set("A.B.2", mkNode("A.B.2", "A.B", 2, 3));
  nodes.set("A.C", mkNode("A.C", "A", 1, 5));
  return { rootId: "A", nodes };
}

describe("layoutToSvg", () => {
  const layout = layoutSunburst(makeSubtree());

  it("opens with an <svg> root and closes with </svg>", () => {
    const svg = layoutToSvg(layout, { width: 400, height: 400 });
    expect(svg.startsWith("<svg")).toBe(true);
    expect(svg.endsWith("</svg>")).toBe(true);
    expect(svg).toContain('viewBox="0 0 400 400"');
  });

  it("emits one <path> per non-degenerate slice", () => {
    const svg = layoutToSvg(layout, { width: 400, height: 400 });
    const matches = svg.match(/<path /g) ?? [];
    expect(matches.length).toBe(layout.length);
  });

  it("includes <title> children with node id and count for tooltips", () => {
    const svg = layoutToSvg(layout, { width: 400, height: 400 });
    expect(svg).toContain("A.B.1");
    expect(svg).toContain("Label of A.B.1");
  });

  it("escapes characters that would break XML", () => {
    const subtree = makeSubtree();
    const tricky = new Map(subtree.nodes);
    const ab = tricky.get("A.B")!;
    tricky.set("A.B", { ...ab, label: `<x & y>` });
    const layout2 = layoutSunburst({ rootId: "A", nodes: tricky });
    const svg = layoutToSvg(layout2, { width: 200, height: 200 });
    expect(svg).toContain("&lt;x &amp; y&gt;");
    expect(svg).not.toContain("<x & y>");
  });

  it("escapes node colors so they cannot break out of fill", () => {
    const subtree = makeSubtree();
    const tricky = new Map(subtree.nodes);
    tricky.set("A.B", { ...tricky.get("A.B")!, color: 'x" onmouseover="alert(1)' });
    const svg = layoutToSvg(layoutSunburst({ rootId: "A", nodes: tricky }), {
      width: 200,
      height: 200,
    });
    expect(svg).not.toContain('" onmouseover="');
    expect(svg).toContain('fill="x&quot; onmouseover=&quot;alert(1)"');
  });

  it("omits the background rect when background is null", () => {
    const svg = layoutToSvg(layout, { width: 200, height: 200, background: null });
    expect(svg).not.toContain("<rect");
  });

  it("emits an SVG-level <title> when title option is set", () => {
    const svg = layoutToSvg(layout, { width: 200, height: 200, title: "X" });
    // first <title> appears before any <path>
    const firstTitle = svg.indexOf("<title>");
    const firstPath = svg.indexOf("<path");
    expect(firstTitle).toBeGreaterThan(-1);
    expect(firstTitle).toBeLessThan(firstPath);
    expect(svg.slice(firstTitle, firstTitle + 30)).toContain("X");
  });

  it("uses the light publication theme's white background and a subtle slice stroke", () => {
    const svg = layoutToSvg(layout, {
      width: 400,
      height: 400,
      theme: PUBLICATION_LIGHT_THEME,
    });
    expect(svg).toContain(`fill="${PUBLICATION_LIGHT_THEME.background}"`);
    // The publication theme keeps a faint slice stroke so individual slices
    // remain distinguishable in print — every emitted <path> should carry one.
    const pathCount = (svg.match(/<path /g) ?? []).length;
    const strokeCount = (svg.match(/<path [^>]*stroke=/g) ?? []).length;
    expect(strokeCount).toBe(pathCount);
    expect(svg).toContain(`stroke="${PUBLICATION_LIGHT_THEME.stroke}"`);
  });

  it("threads the theme's fontFamily through visible header bands", () => {
    const customTheme: ExportTheme = {
      ...EXPORT_THEME_DEFAULT,
      fontFamily: "Inter, ui-sans-serif",
    };
    const svg = layoutToSvg(layout, {
      width: 600,
      height: 600,
      theme: customTheme,
      title: "Figure 1",
      caption: "Hand-curated",
      showHeader: true,
    });
    // Both the title (top band) and caption (bottom band) carry the font.
    const fontMatches = svg.match(/font-family="Inter, ui-sans-serif"/g) ?? [];
    expect(fontMatches.length).toBeGreaterThanOrEqual(2);
    expect(svg).toContain(">Figure 1<");
    expect(svg).toContain(">Hand-curated<");
  });

  it("falls back to the dark default theme when none is provided", () => {
    const svg = layoutToSvg(layout, { width: 200, height: 200 });
    expect(svg).toContain(`fill="${EXPORT_THEME_DEFAULT.background}"`);
  });

  it("renders structured caption lines and honours muted styling", () => {
    const svg = layoutToSvg(layout, {
      width: 400,
      height: 400,
      theme: EXPORT_THEME_DEFAULT,
      labels: [
        {
          text: "GO:0008150",
          position: "below",
          fontSize: 13,
          bold: false,
          align: "center",
          muted: true,
        },
        {
          text: "biological_process",
          position: "above",
          fontSize: 18,
          bold: true,
          align: "center",
          muted: false,
        },
      ],
    });
    expect(svg).toContain(">GO:0008150<");
    expect(svg).toContain(">biological_process<");
    // Header line is bold + primary color; id line is muted (sublabel color).
    expect(svg).toContain(
      `font-weight="700" fill="${EXPORT_THEME_DEFAULT.labelColor}"`,
    );
    expect(svg).toContain(`fill="${EXPORT_THEME_DEFAULT.sublabelColor}"`);
  });

  it("ignores structured labels for interactive exports (host draws chrome)", () => {
    const svg = layoutToSvg(layout, {
      width: 400,
      height: 400,
      interactive: true,
      labels: [
        {
          text: "should-not-appear",
          position: "above",
          fontSize: 14,
          bold: false,
          align: "center",
          muted: false,
        },
      ],
    });
    expect(svg).not.toContain("should-not-appear");
  });
});

describe("ontologyToTsv", () => {
  function buildParentBased(): Ontology {
    const tsv = [
      "ID\tParent\tLabel\tDescription\tCounts [Demo]\tColor",
      "root\t\tRoot\tThe root\t0\t#FFFFFF",
      "a\troot\tAlpha\tFirst child\t5\t#FF0000",
      "b\troot\tBeta\tSecond child\t12\t#00FF00",
      "a.1\ta\tA-One\tLeaf\t2\t#0000FF",
    ].join("\n");
    return parseTsv(tsv);
  }

  it("round-trips a parent-based ontology back through the parser", () => {
    const original = buildParentBased();
    const tsv = ontologyToTsv(original);
    const reparsed = parseTsv(tsv);

    expect(reparsed.format).toBe("parent-based");
    expect(reparsed.countLabel).toBe("Demo");
    expect(reparsed.nodeCount).toBe(original.nodeCount);

    const root = reparsed.subtrees.get("root")!;
    expect(root.nodes.get("a")!.count).toBe(5);
    expect(root.nodes.get("b")!.count).toBe(12);
    expect(root.nodes.get("a.1")!.parent).toBe("a");
    expect(root.nodes.get("a")!.color).toBe("#FF0000");
  });

  it("emits the OntoloViz parent-based header with the count label", () => {
    const tsv = ontologyToTsv(buildParentBased());
    const header = tsv.split("\n")[0]!;
    expect(header).toBe("ID\tParent\tLabel\tDescription\tCounts [Demo]\tColor");
  });

  it("sorts rows by count descending within each subtree", () => {
    const tsv = ontologyToTsv(buildParentBased());
    const lines = tsv.trim().split("\n").slice(1);
    const counts = lines.map((line) => Number(line.split("\t")[4]));
    // root(0), a(5), b(12), a.1(2) → desc: 12, 5, 2, 0
    expect(counts).toEqual([12, 5, 2, 0]);
  });

  it("zeros counts and whitens colors in template mode", () => {
    const tsv = ontologyToTsv(buildParentBased(), { template: true });
    const lines = tsv.trim().split("\n").slice(1);
    for (const line of lines) {
      const cols = line.split("\t");
      expect(cols[4]).toBe("0");
      expect(cols[5]).toBe("#FFFFFF");
    }
  });

  it("escapes tabs and newlines inside cell values", () => {
    const tsv = [
      "ID\tParent\tLabel\tDescription\tCounts\tColor",
      "x\t\tname\tfirst\\tsecond\n\nmultiline\t0\t#000000",
    ]
      .join("\n")
      .replace("\\t", "\t");
    const reparsed = parseTsv(tsv);
    const out = ontologyToTsv(reparsed);
    const dataLine = out.trim().split("\n")[1]!;
    expect(dataLine.split("\t")).toHaveLength(6);
    expect(dataLine).not.toMatch(/\n/);
  });

  it("uses the ATC header for ATC ontologies", () => {
    const atc = parseTsv(
      [
        "ATC code\tLevel\tLabel\tComment\tCounts [Pheno]\tColor",
        "A\t1\tAlimentary tract\t\t0\t#FFFFFF",
        "A01\t2\tStomatological\t\t3\t#123456",
      ].join("\n"),
    );
    const out = ontologyToTsv(atc);
    expect(out.split("\n")[0]).toBe(
      "ATC code\tLevel\tLabel\tComment\tCounts [Pheno]\tColor",
    );
    const reparsed = parseTsv(out);
    expect(reparsed.format).toBe("atc");
    expect(reparsed.subtrees.get("A")!.nodes.get("A01")!.count).toBe(3);
  });

  it("collapses MeSH tree-ids that share a meshId into a single `|`-joined row", () => {
    // Two tree positions for the same MeSH ID — the parser expands them into
    // two Nodes; the exporter must collapse them back to one row.
    const source = [
      "MeSH ID\tTree ID\tName\tDescription\tComment\tCounts\tColor",
      "D000001\tC23.888.592\tShared term\t\t\t9\t#ABCDEF",
      "D000001\tC23.888.821\tShared term\t\t\t9\t#ABCDEF",
    ].join("\n");
    const ontology = parseTsv(source);

    const out = ontologyToTsv(ontology);
    const dataLines = out.trim().split("\n").slice(1);

    const sharedRows = dataLines.filter((line) => line.startsWith("D000001\t"));
    expect(sharedRows).toHaveLength(1);
    const cols = sharedRows[0]!.split("\t");
    expect(cols[1]).toBe("C23.888.592|C23.888.821");

    // And the resulting file still round-trips to the same expanded shape.
    const reparsed = parseTsv(out);
    const root = reparsed.subtrees.get("C23")!;
    expect(root.nodes.get("C23.888.592")!.count).toBe(9);
    expect(root.nodes.get("C23.888.821")!.count).toBe(9);
    expect(root.nodes.get("C23.888.592")!.meshId).toBe("D000001");
  });

  it("skips synthetic placeholder nodes", () => {
    // Separator-based input where the intermediate parent is missing — the
    // parser backfills "A.B" as synthetic. Export must not write it back.
    const ontology = parseTsv(
      [
        "MeSH ID\tTree ID\tName\tDescription\tComment\tCounts\tColor",
        "x1\tA\tRoot\t\t\t0\t#FFFFFF",
        "x2\tA.B.C\tLeaf\t\t\t1\t#FFFFFF",
      ].join("\n"),
    );
    const out = ontologyToTsv(ontology);
    const dataLines = out.trim().split("\n").slice(1);
    const ids = dataLines.map((line) => line.split("\t")[1]);
    expect(ids).toContain("A");
    expect(ids).toContain("A.B.C");
    expect(ids).not.toContain("A.B");
  });
});

describe("overviewToSvg", () => {
  function buildTwoSubtrees() {
    return parseTsv(
      [
        "ID\tParent\tLabel\tDescription\tCounts\tColor",
        "A\t\tAlpha root\t\t0\t#FFFFFF",
        "A.1\tA\tA-One\t\t3\t#FF0000",
        "B\t\tBeta root\t\t0\t#FFFFFF",
        "B.1\tB\tB-One\t\t5\t#00FF00",
      ].join("\n"),
    );
  }

  it("emits one <svg> root with both subtree labels", async () => {
    const { overviewToSvg } = await import("@/lib/export/overview");
    const svg = overviewToSvg(buildTwoSubtrees());
    expect(svg.startsWith("<svg")).toBe(true);
    expect(svg.endsWith("</svg>")).toBe(true);
    expect(svg).toContain(">A<");
    expect(svg).toContain(">B<");
    expect(svg).toContain("Alpha root");
    expect(svg).toContain("Beta root");
  });

  it("places tiles at distinct transforms so subtrees don't overlap", async () => {
    const { overviewToSvg } = await import("@/lib/export/overview");
    const svg = overviewToSvg(buildTwoSubtrees(), { columns: 2 });
    const transforms = [
      ...svg.matchAll(/<g transform="translate\(([^,]+), ([^)]+)\)"/g),
    ].map((m) => `${m[1]},${m[2]}`);
    expect(transforms.length).toBe(2);
    expect(new Set(transforms).size).toBe(2);
  });

  it("escapes labels containing markup", async () => {
    const { overviewToSvg } = await import("@/lib/export/overview");
    const ontology = parseTsv(
      [
        "ID\tParent\tLabel\tDescription\tCounts\tColor",
        "X\t\t<bad & label>\t\t0\t#FFFFFF",
      ].join("\n"),
    );
    const svg = overviewToSvg(ontology);
    expect(svg).toContain("&lt;bad &amp; label&gt;");
    expect(svg).not.toContain("<bad & label>");
  });

  it("escapes node colors so they cannot break out of fill", async () => {
    const { overviewToSvg } = await import("@/lib/export/overview");
    const ontology = parseTsv(
      [
        "ID\tParent\tLabel\tDescription\tCounts\tColor",
        "X\t\tRoot\t\t0\t#FFFFFF",
        'X.1\tX\tChild\t\t3\tx" onmouseover="alert(1)',
      ].join("\n"),
    );
    const svg = overviewToSvg(ontology);
    expect(svg).not.toContain('" onmouseover="');
  });

  it("respects the light publication theme for tile backgrounds and fonts", async () => {
    const { overviewToSvg } = await import("@/lib/export/overview");
    const svg = overviewToSvg(buildTwoSubtrees(), {
      theme: PUBLICATION_LIGHT_THEME,
      tileBorder: false,
    });
    expect(svg).toContain(`fill="${PUBLICATION_LIGHT_THEME.background}"`);
    expect(svg).toContain(`font-family="${PUBLICATION_LIGHT_THEME.fontFamily}"`);
    // Tile borders are off, so no stroke attribute on `<rect class="ov-tile-bg">`.
    expect(svg).not.toMatch(/<rect class="ov-tile-bg"[^>]*stroke="/);
  });

  it("shifts the id label below the tile when its position is 'below'", async () => {
    const { overviewToSvg } = await import("@/lib/export/overview");
    const svgAbove = overviewToSvg(buildTwoSubtrees(), {
      labelPositions: { id: "above", count: "above", name: "above" },
    });
    const svgBelow = overviewToSvg(buildTwoSubtrees(), {
      labelPositions: { id: "below", count: "above", name: "above" },
    });
    const idAbove = svgAbove.match(/<text [^>]*y="(\d+)"[^>]*>A<\/text>/);
    const idBelow = svgBelow.match(/<text [^>]*y="(\d+)"[^>]*>A<\/text>/);
    expect(idAbove).not.toBeNull();
    expect(idBelow).not.toBeNull();
    expect(Number(idBelow![1])).toBeGreaterThan(Number(idAbove![1]));
  });

  it("snaps overlay labels to slots — id top-left, count top-right, name bottom-center", async () => {
    const { overviewToSvg } = await import("@/lib/export/overview");
    const tileSize = 320;
    const svg = overviewToSvg(buildTwoSubtrees(), {
      tileSize,
      labels: { id: true, count: true, name: true },
      labelPositions: { id: "overlay", count: "overlay", name: "overlay" },
    });
    // Extract the three labels for the first tile (id="A", count="2 nodes",
    // name="Alpha root").
    const idMatch = svg.match(
      /<text [^>]*y="(\d+)"[^>]*text-anchor="(\w+)"[^>]*>A<\/text>/,
    );
    const countMatch = svg.match(
      /<text [^>]*y="(\d+)"[^>]*text-anchor="(\w+)"[^>]*>2 nodes<\/text>/,
    );
    const nameMatch = svg.match(
      /<text [^>]*y="(\d+)"[^>]*text-anchor="(\w+)"[^>]*>Alpha root<\/text>/,
    );
    expect(idMatch).not.toBeNull();
    expect(countMatch).not.toBeNull();
    expect(nameMatch).not.toBeNull();
    // id + count share the top row baseline; both above tile mid.
    expect(idMatch![1]).toBe(countMatch![1]);
    expect(Number(idMatch![1])).toBeLessThan(tileSize / 2);
    // Slot-controlled anchors.
    expect(idMatch![2]).toBe("start");
    expect(countMatch![2]).toBe("end");
    expect(nameMatch![2]).toBe("middle");
    // Name sits below tile mid.
    expect(Number(nameMatch![1])).toBeGreaterThan(tileSize / 2);
  });

  it("places each label independently — id overlay, name below", async () => {
    const { overviewToSvg } = await import("@/lib/export/overview");
    const svg = overviewToSvg(buildTwoSubtrees(), {
      tileSize: 300,
      labels: { id: true, count: false, name: true },
      labelPositions: { id: "overlay", count: "below", name: "below" },
    });
    // Overlay id sits inside the tile (y < aboveBandH=0 + tileSize); name
    // sits in the below band (y >= tileSize). Both labels should appear.
    const idMatch = svg.match(/<text [^>]*y="(\d+)"[^>]*>A<\/text>/);
    const nameMatch = svg.match(/<text [^>]*y="(\d+)"[^>]*>Alpha root<\/text>/);
    expect(idMatch).not.toBeNull();
    expect(nameMatch).not.toBeNull();
    expect(Number(idMatch![1])).toBeLessThan(300);
    expect(Number(nameMatch![1])).toBeGreaterThan(300);
  });

  it("burns visible title + caption bands when showHeader is true", async () => {
    const { overviewToSvg } = await import("@/lib/export/overview");
    const svg = overviewToSvg(buildTwoSubtrees(), {
      title: "Overview figure",
      caption: "All subtrees",
      showHeader: true,
    });
    expect(svg).toContain(">Overview figure<");
    expect(svg).toContain(">All subtrees<");
  });
});

describe("buildStandaloneHtml", () => {
  const subtree = makeSubtree();

  it("returns a doctype + html document", () => {
    const html = buildStandaloneHtml(subtree, { width: 200, height: 200 });
    expect(html.startsWith("<!doctype html>")).toBe(true);
    expect(html).toContain("<html");
    expect(html).toContain("</html>");
  });

  it("embeds the initial SVG inline", () => {
    const html = buildStandaloneHtml(subtree, { width: 200, height: 200 });
    expect(html).toContain("<svg");
    expect(html).toContain("</svg>");
  });

  it("renders the optional caption escaped", () => {
    const html = buildStandaloneHtml(subtree, {
      width: 200,
      height: 200,
      caption: "5 < 10 & rising",
    });
    expect(html).toContain("5 &lt; 10 &amp; rising");
    expect(html).toContain("<figcaption");
  });

  it("uses documentTitle for the <head><title>", () => {
    const html = buildStandaloneHtml(subtree, {
      width: 200,
      height: 200,
      documentTitle: "My export",
    });
    expect(html).toMatch(/<title>My export<\/title>/);
  });

  it("ships interactive paths with data-id, runtime, breadcrumb host, tooltip", () => {
    const html = buildStandaloneHtml(subtree, { width: 200, height: 200 });
    expect(html).toContain('data-id="A.B.1"');
    // Native per-slice <title> children are gone (the document-level
    // <head><title> remains).
    expect(html).not.toMatch(/<path[^>]*><title>/);
    expect(html).toContain('id="ov-tip"');
    expect(html).toContain('id="ov-crumbs"');
    // Runtime is inlined.
    expect(html).toContain("window.OntoloViz");
    expect(html).toContain("mount");
    // Full subtree node graph is inlined (not just the laid-out slices),
    // so the runtime can re-partition on any focus change.
    expect(html).toContain('"rootId":"A"');
    expect(html).toContain('"id":"A.B.2"');
  });

  it("escapes </script> sequences inside the inlined JSON map", () => {
    const sub = makeSubtree();
    const tricky = new Map(sub.nodes);
    const ab = tricky.get("A.B")!;
    tricky.set("A.B", { ...ab, description: "before </script> after" });
    const html = buildStandaloneHtml(
      { rootId: "A", nodes: tricky },
      { width: 200, height: 200 },
    );
    expect(html).not.toContain("</script> after");
    expect(html).toContain("\\u003c/script> after");
  });

  it("uses initialFocus when provided", () => {
    const html = buildStandaloneHtml(subtree, {
      width: 200,
      height: 200,
      initialFocus: "A.B",
    });
    expect(html).toContain('"initialFocus":"A.B"');
  });
});

describe("overviewToHtml (interactive)", () => {
  function buildTwoSubtrees() {
    return parseTsv(
      [
        "ID\tParent\tLabel\tDescription\tCounts\tColor",
        "A\t\tAlpha root\t\t0\t#FFFFFF",
        "A.1\tA\tA-One\t\t3\t#FF0000",
        "B\t\tBeta root\t\t0\t#FFFFFF",
        "B.1\tB\tB-One\t\t5\t#00FF00",
      ].join("\n"),
    );
  }

  it("wraps tiles as clickable groups with a rootId data attribute", async () => {
    const { overviewToHtml } = await import("@/lib/export/overview");
    const html = overviewToHtml(buildTwoSubtrees());
    expect(html).toContain('class="ov-tile"');
    expect(html).toContain('data-rootid="A"');
    expect(html).toContain('data-rootid="B"');
    expect(html).toContain('class="ov-tile-hit"');
  });

  it("inlines the per-subtree node graph and mounts the runtime", async () => {
    const { overviewToHtml } = await import("@/lib/export/overview");
    const html = overviewToHtml(buildTwoSubtrees());
    expect(html).toContain("window.OntoloViz");
    // Both subtrees' graphs are shipped (drill-down needs full nodes).
    expect(html).toContain('"A":{"rootId":"A"');
    expect(html).toContain('"B":{"rootId":"B"');
    expect(html).toContain('id="ov-back"');
    expect(html).toContain('id="ov-grid"');
    expect(html).toContain('id="ov-stage"');
  });
});
