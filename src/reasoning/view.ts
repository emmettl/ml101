/** Lesson 15's chart: for each length of sum, how often the model writes working, and how often it is right. */

import { applyChartSize, responsiveChartSize } from "../shared/chart-size";
import { svgElement } from "../shared/plot";
import { LENGTHS, type Outcome } from "./engine";

export function drawOutcome(svg: SVGSVGElement, outcome: Outcome): void {
  const rowHeight = 46;
  const size = responsiveChartSize(svg, { width: 900, height: 40 + LENGTHS.length * rowHeight }, 1);
  applyChartSize(svg, size);
  svg.replaceChildren();
  svg.classList.add("plot");
  const { width } = size;
  const narrow = width < 560;
  const left = narrow ? 74 : 110;
  const right = narrow ? 44 : 150;
  const top = 26;
  const span = width - left - right;
  const x = (share: number) => left + share * span;

  for (const share of [0, 0.5, 1])
    svg.append(
      svgElement("line", {
        x1: x(share),
        x2: x(share),
        y1: top,
        y2: top + LENGTHS.length * rowHeight,
        class: "plot-grid",
      }),
      svgElement(
        "text",
        { x: x(share), y: top - 8, "text-anchor": "middle", class: "plot-axis" },
        `${share * 100}%`,
      ),
    );

  LENGTHS.forEach((length, index) => {
    const y = top + index * rowHeight;
    const bars: [number, string, string][] = [
      [outcome.thinks[index], "plot-bar chosen", "writes working"],
      [outcome.accuracy[index], "plot-bar course", "right"],
    ];
    svg.append(
      svgElement(
        "text",
        { x: left - 8, y: y + 26, "text-anchor": "end", class: "plot-label strong" },
        `${length} digit${length === 1 ? "" : "s"}`,
      ),
    );
    bars.forEach(([share, kind, label], bar) => {
      const top = y + 5 + bar * 18;
      svg.append(
        svgElement("rect", {
          x: left,
          y: top,
          width: Math.max(2, x(share) - left).toFixed(1),
          height: 15,
          rx: 2,
          class: kind,
        }),
        svgElement(
          "text",
          { x: x(share) + 6, y: top + 12, class: "plot-axis" },
          narrow ? `${Math.round(share * 100)}%` : `${Math.round(share * 100)}% ${label}`,
        ),
      );
    });
  });
}
