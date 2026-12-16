/**
 * GENERATED from python/harness/charts/plotly_catalog.py — the 135 Plotly chart recipes.
 * Every entry is a labelled synthetic preview fixture rendered through the real
 * ResponseChart/Plotly surface. Never live market/model/backtest data.
 */
import type { MlChartDefinition } from './ml-charts';

export interface PlotlyChartDefinition extends MlChartDefinition {
  group: string;
  marks: string[];
}

const RAW: Array<{ id: string; title: string; group: string; description: string; marks: Array<Record<string, unknown>> }> = [
  {
    "id": "bar",
    "title": "Bar chart",
    "group": "Bar charts and their relatives",
    "description": "Bar chart � a Plotly-style chart (Bar charts and their relatives) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "bar",
        "name": "Bar",
        "x": [
          "Jan",
          "Feb",
          "Mar",
          "Apr",
          "May",
          "Jun",
          "Jul",
          "Aug"
        ],
        "y": [
          12,
          18,
          15,
          24,
          21,
          30,
          27,
          36
        ]
      }
    ]
  },
  {
    "id": "stacked-bar",
    "title": "Stacked bar chart",
    "group": "Bar charts and their relatives",
    "description": "Stacked bar chart � a Plotly-style chart (Bar charts and their relatives) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "bar",
        "name": "A",
        "x": [
          "Jan",
          "Feb",
          "Mar",
          "Apr",
          "May",
          "Jun",
          "Jul",
          "Aug"
        ],
        "y": [
          12,
          18,
          15,
          20
        ],
        "stack": "s"
      },
      {
        "type": "bar",
        "name": "B",
        "x": [
          "Jan",
          "Feb",
          "Mar",
          "Apr",
          "May",
          "Jun",
          "Jul",
          "Aug"
        ],
        "y": [
          8,
          10,
          12,
          9
        ],
        "stack": "s"
      }
    ]
  },
  {
    "id": "lollipop",
    "title": "Lollipop chart",
    "group": "Bar charts and their relatives",
    "description": "Lollipop chart � a Plotly-style chart (Bar charts and their relatives) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "stem",
        "name": "Stem",
        "x": [
          "Jan",
          "Feb",
          "Mar",
          "Apr",
          "May",
          "Jun",
          "Jul",
          "Aug"
        ],
        "y": [
          12,
          18,
          15,
          24,
          21,
          30,
          27,
          36
        ]
      }
    ]
  },
  {
    "id": "dot-plot",
    "title": "Dot plot",
    "group": "Bar charts and their relatives",
    "description": "Dot plot � a Plotly-style chart (Bar charts and their relatives) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "scatter",
        "name": "Scatter",
        "x": [
          1,
          2,
          3,
          4,
          5,
          6,
          7,
          8
        ],
        "y": [
          12,
          18,
          15,
          24,
          21,
          30,
          27,
          36
        ]
      }
    ]
  },
  {
    "id": "dumbbell",
    "title": "Dumbbell chart",
    "group": "Bar charts and their relatives",
    "description": "Dumbbell chart � a Plotly-style chart (Bar charts and their relatives) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "scatter",
        "name": "Start",
        "x": [
          "Jan",
          "Feb",
          "Mar",
          "Apr",
          "May",
          "Jun",
          "Jul",
          "Aug"
        ],
        "y": [
          10,
          12,
          9,
          14,
          11,
          16,
          13,
          18
        ]
      },
      {
        "type": "scatter",
        "name": "End",
        "x": [
          "Jan",
          "Feb",
          "Mar",
          "Apr",
          "May",
          "Jun",
          "Jul",
          "Aug"
        ],
        "y": [
          14,
          17,
          13,
          19,
          16,
          22,
          18,
          25
        ]
      }
    ]
  },
  {
    "id": "pareto",
    "title": "Pareto chart",
    "group": "Bar charts and their relatives",
    "description": "Pareto chart � a Plotly-style chart (Bar charts and their relatives) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "bar",
        "name": "Bar",
        "x": [
          "Jan",
          "Feb",
          "Mar",
          "Apr",
          "May",
          "Jun",
          "Jul",
          "Aug"
        ],
        "y": [
          40,
          28,
          18,
          9,
          5
        ]
      },
      {
        "type": "line",
        "name": "Cumulative %",
        "x": [
          "Jan",
          "Feb",
          "Mar",
          "Apr",
          "May"
        ],
        "y": [
          40,
          68,
          86,
          95,
          100
        ]
      }
    ]
  },
  {
    "id": "waterfall",
    "title": "Waterfall chart",
    "group": "Bar charts and their relatives",
    "description": "Waterfall chart � a Plotly-style chart (Bar charts and their relatives) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "waterfall",
        "name": "Waterfall",
        "x": [
          "Start",
          "Revenue",
          "Costs",
          "Tax",
          "Net"
        ],
        "y": [
          100,
          42,
          -24,
          -9,
          109
        ]
      }
    ]
  },
  {
    "id": "likert-scale",
    "title": "Likert scale chart",
    "group": "Bar charts and their relatives",
    "description": "Likert scale chart � a Plotly-style chart (Bar charts and their relatives) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "bar",
        "name": "Disagree",
        "x": [
          "Jan",
          "Feb",
          "Mar",
          "Apr",
          "May",
          "Jun",
          "Jul",
          "Aug"
        ],
        "y": [
          -3,
          -2,
          -4,
          -1
        ]
      },
      {
        "type": "bar",
        "name": "Agree",
        "x": [
          "Jan",
          "Feb",
          "Mar",
          "Apr",
          "May",
          "Jun",
          "Jul",
          "Aug"
        ],
        "y": [
          4,
          3,
          2,
          5
        ]
      }
    ]
  },
  {
    "id": "radar",
    "title": "Radar chart",
    "group": "Bar charts and their relatives",
    "description": "Radar chart � a Plotly-style chart (Bar charts and their relatives) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "line",
        "name": "Line",
        "x": [
          "Momentum",
          "Value",
          "Quality",
          "Low vol",
          "Growth"
        ],
        "y": [
          0.78,
          0.52,
          0.66,
          0.44,
          0.83
        ]
      }
    ]
  },
  {
    "id": "3d-bar",
    "title": "3D bar chart",
    "group": "Bar charts and their relatives",
    "description": "3D bar chart � a Plotly-style chart (Bar charts and their relatives) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "bar",
        "name": "Bar",
        "x": [
          "A",
          "B",
          "C"
        ],
        "y": [
          12,
          18,
          15
        ],
        "z": [
          4,
          6,
          5
        ]
      }
    ]
  },
  {
    "id": "word-cloud",
    "title": "Word cloud",
    "group": "Bar charts and their relatives",
    "description": "Word cloud � a Plotly-style chart (Bar charts and their relatives) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "label",
        "name": "Peak",
        "x": [
          1,
          2,
          3
        ],
        "y": [
          2,
          3,
          2
        ],
        "label": "markets inflation growth"
      }
    ]
  },
  {
    "id": "pie",
    "title": "Pie chart",
    "group": "Parts of a whole",
    "description": "Pie chart � a Plotly-style chart (Parts of a whole) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "pie",
        "name": "Pie",
        "labels": [
          "A",
          "B",
          "C",
          "D"
        ],
        "values": [
          38,
          26,
          21,
          15
        ]
      }
    ]
  },
  {
    "id": "treemap",
    "title": "Treemap",
    "group": "Parts of a whole",
    "description": "Treemap � a Plotly-style chart (Parts of a whole) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "treemap",
        "name": "Treemap",
        "labels": [
          "Tech",
          "Software",
          "Semis",
          "Financials",
          "Banks"
        ],
        "parents": [
          "",
          "Tech",
          "Tech",
          "",
          "Financials"
        ],
        "values": [
          40,
          22,
          18,
          30,
          16
        ]
      }
    ]
  },
  {
    "id": "sunburst",
    "title": "Sunburst chart",
    "group": "Parts of a whole",
    "description": "Sunburst chart � a Plotly-style chart (Parts of a whole) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "sunburst",
        "name": "Sunburst",
        "labels": [
          "Tech",
          "Software",
          "Semis",
          "Financials",
          "Banks"
        ],
        "parents": [
          "",
          "Tech",
          "Tech",
          "",
          "Financials"
        ],
        "values": [
          40,
          22,
          18,
          30,
          16
        ]
      }
    ]
  },
  {
    "id": "icicle",
    "title": "Icicle chart",
    "group": "Parts of a whole",
    "description": "Icicle chart � a Plotly-style chart (Parts of a whole) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "icicle",
        "name": "Icicle",
        "labels": [
          "Tech",
          "Software",
          "Semis",
          "Financials",
          "Banks"
        ],
        "parents": [
          "",
          "Tech",
          "Tech",
          "",
          "Financials"
        ],
        "values": [
          40,
          22,
          18,
          30,
          16
        ]
      }
    ]
  },
  {
    "id": "flame-graph",
    "title": "Flame graph",
    "group": "Parts of a whole",
    "description": "Flame graph � a Plotly-style chart (Parts of a whole) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "icicle",
        "name": "Icicle",
        "labels": [
          "root",
          "main",
          "io",
          "parse"
        ],
        "parents": [
          "",
          "root",
          "root",
          "main"
        ],
        "values": [
          100,
          60,
          25,
          35
        ]
      }
    ]
  },
  {
    "id": "marimekko",
    "title": "Marimekko chart",
    "group": "Parts of a whole",
    "description": "Marimekko chart � a Plotly-style chart (Parts of a whole) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "bar",
        "name": "A",
        "x": [
          "Jan",
          "Feb",
          "Mar",
          "Apr",
          "May",
          "Jun",
          "Jul",
          "Aug"
        ],
        "y": [
          20,
          35,
          25
        ],
        "stack": "s"
      },
      {
        "type": "bar",
        "name": "B",
        "x": [
          "Jan",
          "Feb",
          "Mar",
          "Apr",
          "May",
          "Jun",
          "Jul",
          "Aug"
        ],
        "y": [
          30,
          25,
          20
        ],
        "stack": "s"
      }
    ]
  },
  {
    "id": "waffle",
    "title": "Waffle chart",
    "group": "Parts of a whole",
    "description": "Waffle chart � a Plotly-style chart (Parts of a whole) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "heatmap",
        "name": "Matrix",
        "matrix": [
          [
            1,
            1,
            1,
            1,
            1,
            1,
            1,
            1,
            1,
            1
          ],
          [
            1,
            1,
            1,
            1,
            1,
            1,
            1,
            1,
            1,
            1
          ],
          [
            1,
            1,
            1,
            1,
            1,
            1,
            1,
            1,
            1,
            1
          ],
          [
            1,
            1,
            1,
            1,
            1,
            1,
            1,
            1,
            1,
            1
          ],
          [
            1,
            1,
            1,
            1,
            1,
            1,
            1,
            1,
            1,
            1
          ],
          [
            1,
            1,
            1,
            1,
            1,
            1,
            1,
            1,
            1,
            1
          ],
          [
            1,
            1,
            1,
            1,
            1,
            1,
            1,
            1,
            1,
            1
          ],
          [
            1,
            1,
            1,
            1,
            1,
            1,
            1,
            1,
            1,
            1
          ],
          [
            1,
            1,
            1,
            1,
            1,
            1,
            1,
            1,
            1,
            1
          ],
          [
            1,
            1,
            1,
            1,
            1,
            1,
            1,
            1,
            1,
            1
          ]
        ],
        "rowLabels": [
          "0",
          "1",
          "2",
          "3",
          "4",
          "5",
          "6",
          "7",
          "8",
          "9"
        ],
        "colLabels": [
          "0",
          "1",
          "2",
          "3",
          "4",
          "5",
          "6",
          "7",
          "8",
          "9"
        ]
      }
    ]
  },
  {
    "id": "funnel-area",
    "title": "Funnel area chart",
    "group": "Parts of a whole",
    "description": "Funnel area chart � a Plotly-style chart (Parts of a whole) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "funnelarea",
        "name": "Funnelarea",
        "labels": [
          "A",
          "B",
          "C",
          "D"
        ],
        "values": [
          38,
          26,
          21,
          15
        ]
      }
    ]
  },
  {
    "id": "dendrogram",
    "title": "Dendrogram",
    "group": "Parts of a whole",
    "description": "Dendrogram � a Plotly-style chart (Parts of a whole) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "line",
        "name": "Line",
        "x": [
          0,
          1,
          1,
          2,
          3,
          3
        ],
        "y": [
          0,
          1,
          0,
          2,
          3,
          0
        ]
      }
    ]
  },
  {
    "id": "packed-bubble",
    "title": "Packed bubble chart",
    "group": "Parts of a whole",
    "description": "Packed bubble chart � a Plotly-style chart (Parts of a whole) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "scatter",
        "name": "Scatter",
        "x": [
          1,
          2,
          3,
          1.5,
          2.5
        ],
        "y": [
          1,
          1,
          1,
          2,
          2
        ],
        "sizes": [
          40,
          70,
          30,
          50,
          60
        ]
      }
    ]
  },
  {
    "id": "parliament",
    "title": "Parliament chart",
    "group": "Parts of a whole",
    "description": "Parliament chart � a Plotly-style chart (Parts of a whole) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "scatter",
        "name": "Scatter",
        "x": [
          -3,
          -2,
          -1,
          0,
          1,
          2,
          3
        ],
        "y": [
          0,
          1,
          1,
          1,
          1,
          1,
          0
        ]
      }
    ]
  },
  {
    "id": "upset",
    "title": "UpSet plot",
    "group": "Parts of a whole",
    "description": "UpSet plot � a Plotly-style chart (Parts of a whole) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "bar",
        "name": "Bar",
        "x": [
          "A",
          "AB",
          "B",
          "C",
          "AC"
        ],
        "y": [
          20,
          12,
          8,
          15,
          6
        ]
      },
      {
        "type": "heatmap",
        "name": "Matrix",
        "matrix": [
          [
            1,
            1,
            0
          ],
          [
            1,
            0,
            0
          ],
          [
            0,
            1,
            0
          ],
          [
            0,
            0,
            1
          ],
          [
            1,
            0,
            1
          ]
        ],
        "rowLabels": [
          "A",
          "B",
          "C",
          "D"
        ],
        "colLabels": [
          "A",
          "B",
          "C",
          "D"
        ]
      }
    ]
  },
  {
    "id": "venn",
    "title": "Venn diagram",
    "group": "Parts of a whole",
    "description": "Venn diagram � a Plotly-style chart (Parts of a whole) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "venn",
        "name": "Venn",
        "labels": [
          "A",
          "B",
          "C",
          "D"
        ],
        "values": [
          38,
          26,
          21,
          15
        ]
      }
    ]
  },
  {
    "id": "histogram",
    "title": "Histogram",
    "group": "Distributions",
    "description": "Histogram � a Plotly-style chart (Distributions) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "histogram",
        "name": "Histogram",
        "values": [
          -2.4,
          -1.2,
          -0.5,
          0.1,
          0.8,
          1.5,
          2.2,
          3.1
        ]
      }
    ]
  },
  {
    "id": "density-plot",
    "title": "Density plot",
    "group": "Distributions",
    "description": "Density plot � a Plotly-style chart (Distributions) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "density",
        "name": "Density",
        "values": [
          -2.4,
          -1.2,
          -0.5,
          0.1,
          0.8,
          1.5,
          2.2,
          3.1
        ],
        "x": [
          1,
          2,
          3,
          4,
          5,
          6,
          7,
          8
        ],
        "y": [
          -2.4,
          -1.2,
          -0.5,
          0.1,
          0.8,
          1.5,
          2.2,
          3.1
        ]
      }
    ]
  },
  {
    "id": "strip-chart",
    "title": "Strip chart",
    "group": "Distributions",
    "description": "Strip chart � a Plotly-style chart (Distributions) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "scatter",
        "name": "Scatter",
        "x": [
          1,
          1,
          1,
          2,
          2,
          2,
          3,
          3
        ],
        "y": [
          -1,
          0,
          1,
          0,
          2,
          3,
          -2,
          1
        ]
      }
    ]
  },
  {
    "id": "box-plot",
    "title": "Box plot",
    "group": "Distributions",
    "description": "Box plot � a Plotly-style chart (Distributions) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "box",
        "name": "Box",
        "values": [
          -2.4,
          -1.2,
          -0.5,
          0.1,
          0.8,
          1.5,
          2.2,
          3.1
        ]
      }
    ]
  },
  {
    "id": "violin-plot",
    "title": "Violin plot",
    "group": "Distributions",
    "description": "Violin plot � a Plotly-style chart (Distributions) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "violin",
        "name": "Violin",
        "values": [
          -2.4,
          -1.2,
          -0.5,
          0.1,
          0.8,
          1.5,
          2.2,
          3.1
        ]
      }
    ]
  },
  {
    "id": "beeswarm",
    "title": "Beeswarm plot",
    "group": "Distributions",
    "description": "Beeswarm plot � a Plotly-style chart (Distributions) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "scatter",
        "name": "Scatter",
        "x": [
          1,
          1.1,
          1.2,
          2,
          2.1,
          2.2
        ],
        "y": [
          0,
          1,
          2,
          0.5,
          1.5,
          2.5
        ]
      }
    ]
  },
  {
    "id": "ridgeline",
    "title": "Ridgeline plot",
    "group": "Distributions",
    "description": "Ridgeline plot � a Plotly-style chart (Distributions) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "ridge",
        "name": "Ridge",
        "x": [
          "Jan",
          "Feb",
          "Mar",
          "Apr",
          "May",
          "Jun",
          "Jul",
          "Aug"
        ],
        "y": [
          1,
          2,
          1,
          3,
          2,
          1
        ]
      }
    ]
  },
  {
    "id": "ecdf",
    "title": "ECDF plot",
    "group": "Distributions",
    "description": "ECDF plot � a Plotly-style chart (Distributions) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "ecdf",
        "name": "Ecdf",
        "values": [
          -2.4,
          -1.2,
          -0.5,
          0.1,
          0.8,
          1.5,
          2.2,
          3.1
        ],
        "x": [
          1,
          2,
          3,
          4,
          5,
          6,
          7,
          8
        ],
        "y": [
          -2.4,
          -1.2,
          -0.5,
          0.1,
          0.8,
          1.5,
          2.2,
          3.1
        ]
      }
    ]
  },
  {
    "id": "population-pyramid",
    "title": "Population pyramid",
    "group": "Distributions",
    "description": "Population pyramid � a Plotly-style chart (Distributions) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "bar",
        "name": "Male",
        "x": [
          "Jan",
          "Feb",
          "Mar",
          "Apr",
          "May",
          "Jun",
          "Jul",
          "Aug"
        ],
        "y": [
          -4,
          -6,
          -5,
          -3
        ]
      },
      {
        "type": "bar",
        "name": "Female",
        "x": [
          "Jan",
          "Feb",
          "Mar",
          "Apr",
          "May",
          "Jun",
          "Jul",
          "Aug"
        ],
        "y": [
          4,
          6,
          5,
          3
        ]
      }
    ]
  },
  {
    "id": "2d-histogram",
    "title": "2D histogram and density contour",
    "group": "Distributions",
    "description": "2D histogram and density contour � a Plotly-style chart (Distributions) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "histogram2d",
        "name": "Histogram2D",
        "x": [
          1,
          2,
          3,
          4,
          5,
          6,
          7,
          8,
          1,
          2,
          3,
          4,
          5,
          6,
          7,
          8,
          1,
          2,
          3,
          4,
          5,
          6,
          7,
          8,
          1,
          2,
          3,
          4,
          5,
          6,
          7,
          8
        ],
        "y": [
          12,
          19,
          17,
          27,
          25,
          35,
          33,
          43,
          20,
          27,
          25,
          35,
          33,
          43,
          41,
          51,
          28,
          35,
          33,
          43,
          41,
          51,
          49,
          59,
          36,
          43,
          41,
          51,
          49,
          59,
          57,
          67
        ]
      }
    ]
  },
  {
    "id": "hexbin",
    "title": "Hexbin plot",
    "group": "Distributions",
    "description": "Hexbin plot � a Plotly-style chart (Distributions) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "hexbin",
        "name": "Hexbin",
        "x": [
          1,
          2,
          3,
          4,
          5,
          6,
          7,
          8,
          1,
          2,
          3,
          4,
          5,
          6,
          7,
          8,
          1,
          2,
          3,
          4,
          5,
          6,
          7,
          8,
          1,
          2,
          3,
          4,
          5,
          6,
          7,
          8
        ],
        "y": [
          12,
          19,
          17,
          27,
          25,
          35,
          33,
          43,
          20,
          27,
          25,
          35,
          33,
          43,
          41,
          51,
          28,
          35,
          33,
          43,
          41,
          51,
          49,
          59,
          36,
          43,
          41,
          51,
          49,
          59,
          57,
          67
        ]
      }
    ]
  },
  {
    "id": "error-bars",
    "title": "Error bars",
    "group": "Distributions",
    "description": "Error bars � a Plotly-style chart (Distributions) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "errorbar",
        "name": "Estimate",
        "x": [
          1,
          2,
          3,
          4,
          5,
          6,
          7,
          8
        ],
        "y": [
          12,
          18,
          15,
          24,
          21,
          30,
          27,
          36
        ],
        "lower": [
          10,
          16,
          13,
          22,
          19,
          28,
          25,
          34
        ],
        "upper": [
          14,
          20,
          17,
          26,
          23,
          32,
          29,
          38
        ]
      }
    ]
  },
  {
    "id": "confidence-band",
    "title": "Confidence band",
    "group": "Distributions",
    "description": "Confidence band � a Plotly-style chart (Distributions) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "line",
        "name": "Line",
        "x": [
          "Jan",
          "Feb",
          "Mar",
          "Apr",
          "May",
          "Jun",
          "Jul",
          "Aug"
        ],
        "y": [
          12,
          18,
          15,
          24,
          21,
          30,
          27,
          36
        ]
      },
      {
        "type": "band",
        "name": "Band",
        "lower": [
          9,
          15,
          12,
          21
        ],
        "upper": [
          15,
          21,
          18,
          27
        ]
      }
    ]
  },
  {
    "id": "qq-plot",
    "title": "Q-Q plot",
    "group": "Distributions",
    "description": "Q-Q plot � a Plotly-style chart (Distributions) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "scatter",
        "name": "Scatter",
        "x": [
          -2,
          -1,
          0,
          1,
          2
        ],
        "y": [
          -1.8,
          -0.9,
          0.1,
          1.2,
          2.1
        ]
      },
      {
        "type": "line",
        "name": "Reference",
        "x": [
          -2,
          2
        ],
        "y": [
          -2,
          2
        ]
      }
    ]
  },
  {
    "id": "lorenz-curve",
    "title": "Lorenz curve",
    "group": "Distributions",
    "description": "Lorenz curve � a Plotly-style chart (Distributions) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "line",
        "name": "Line",
        "x": [
          0,
          0.2,
          0.4,
          0.6,
          0.8,
          1
        ],
        "y": [
          0,
          0.05,
          0.15,
          0.32,
          0.56,
          1
        ]
      }
    ]
  },
  {
    "id": "line",
    "title": "Line chart",
    "group": "Line charts and other charts over time",
    "description": "Line chart � a Plotly-style chart (Line charts and other charts over time) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "line",
        "name": "Line",
        "x": [
          "Jan",
          "Feb",
          "Mar",
          "Apr",
          "May",
          "Jun",
          "Jul",
          "Aug"
        ],
        "y": [
          12,
          18,
          15,
          24,
          21,
          30,
          27,
          36
        ]
      }
    ]
  },
  {
    "id": "shaded-time-periods",
    "title": "Shaded time periods",
    "group": "Line charts and other charts over time",
    "description": "Shaded time periods � a Plotly-style chart (Line charts and other charts over time) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "line",
        "name": "Line",
        "x": [
          "Jan",
          "Feb",
          "Mar",
          "Apr",
          "May",
          "Jun",
          "Jul",
          "Aug"
        ],
        "y": [
          12,
          18,
          15,
          24,
          21,
          30,
          27,
          36
        ]
      }
    ]
  },
  {
    "id": "area",
    "title": "Area chart",
    "group": "Line charts and other charts over time",
    "description": "Area chart � a Plotly-style chart (Line charts and other charts over time) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "area",
        "name": "Area",
        "x": [
          "Jan",
          "Feb",
          "Mar",
          "Apr",
          "May",
          "Jun",
          "Jul",
          "Aug"
        ],
        "y": [
          12,
          18,
          15,
          24,
          21,
          30,
          27,
          36
        ]
      }
    ]
  },
  {
    "id": "dual-axis",
    "title": "Dual-axis chart",
    "group": "Line charts and other charts over time",
    "description": "Dual-axis chart � a Plotly-style chart (Line charts and other charts over time) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "bar",
        "name": "Precip",
        "x": [
          "Jan",
          "Feb",
          "Mar",
          "Apr",
          "May",
          "Jun",
          "Jul",
          "Aug"
        ],
        "y": [
          2,
          4,
          3,
          6
        ]
      },
      {
        "type": "line",
        "name": "Temp",
        "x": [
          "Jan",
          "Feb",
          "Mar",
          "Apr",
          "May",
          "Jun",
          "Jul",
          "Aug"
        ],
        "y": [
          12,
          14,
          16,
          15
        ]
      }
    ]
  },
  {
    "id": "fan-chart",
    "title": "Fan chart",
    "group": "Line charts and other charts over time",
    "description": "Fan chart � a Plotly-style chart (Line charts and other charts over time) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "line",
        "name": "Line",
        "x": [
          "Jan",
          "Feb",
          "Mar",
          "Apr",
          "May",
          "Jun",
          "Jul",
          "Aug"
        ],
        "y": [
          12,
          18,
          15,
          24,
          21,
          30,
          27,
          36
        ]
      },
      {
        "type": "band",
        "name": "Band",
        "lower": [
          8,
          10,
          8,
          12
        ],
        "upper": [
          16,
          26,
          28,
          32
        ]
      }
    ]
  },
  {
    "id": "step-chart",
    "title": "Step chart",
    "group": "Line charts and other charts over time",
    "description": "Step chart � a Plotly-style chart (Line charts and other charts over time) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "line",
        "name": "Line",
        "x": [
          "Jan",
          "Feb",
          "Mar",
          "Apr",
          "May",
          "Jun",
          "Jul",
          "Aug"
        ],
        "y": [
          1,
          1,
          2,
          2,
          3,
          3,
          4,
          4
        ]
      }
    ]
  },
  {
    "id": "slope-chart",
    "title": "Slope chart",
    "group": "Line charts and other charts over time",
    "description": "Slope chart � a Plotly-style chart (Line charts and other charts over time) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "line",
        "name": "Line",
        "x": [
          "Start",
          "End"
        ],
        "y": [
          10,
          22
        ]
      },
      {
        "type": "line",
        "name": "Line",
        "x": [
          "Start",
          "End"
        ],
        "y": [
          18,
          14
        ]
      }
    ]
  },
  {
    "id": "bump-chart",
    "title": "Bump chart",
    "group": "Line charts and other charts over time",
    "description": "Bump chart � a Plotly-style chart (Line charts and other charts over time) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "line",
        "name": "Line",
        "x": [
          "Jan",
          "Feb",
          "Mar",
          "Apr",
          "May",
          "Jun",
          "Jul",
          "Aug"
        ],
        "y": [
          1,
          2,
          1,
          3,
          2,
          1,
          2,
          1
        ]
      },
      {
        "type": "line",
        "name": "Line",
        "x": [
          "Jan",
          "Feb",
          "Mar",
          "Apr",
          "May",
          "Jun",
          "Jul",
          "Aug"
        ],
        "y": [
          2,
          1,
          3,
          1,
          3,
          2,
          1,
          2
        ]
      }
    ]
  },
  {
    "id": "streamgraph",
    "title": "Streamgraph",
    "group": "Line charts and other charts over time",
    "description": "Streamgraph � a Plotly-style chart (Line charts and other charts over time) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "streamgraph",
        "name": "Streamgraph",
        "x": [
          "Jan",
          "Feb",
          "Mar",
          "Apr",
          "May",
          "Jun",
          "Jul",
          "Aug"
        ],
        "y": [
          12,
          18,
          15,
          24,
          21,
          30,
          27,
          36
        ]
      }
    ]
  },
  {
    "id": "small-multiples",
    "title": "Small multiples",
    "group": "Line charts and other charts over time",
    "description": "Small multiples � a Plotly-style chart (Line charts and other charts over time) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "line",
        "name": "Line",
        "x": [
          "Jan",
          "Feb",
          "Mar",
          "Apr",
          "May",
          "Jun",
          "Jul",
          "Aug"
        ],
        "y": [
          12,
          18,
          15,
          24,
          21,
          30,
          27,
          36
        ]
      },
      {
        "type": "area",
        "name": "Area",
        "x": [
          "Jan",
          "Feb",
          "Mar",
          "Apr",
          "May",
          "Jun",
          "Jul",
          "Aug"
        ],
        "y": [
          12,
          18,
          15,
          24,
          21,
          30,
          27,
          36
        ]
      }
    ]
  },
  {
    "id": "sparkline",
    "title": "Sparkline",
    "group": "Line charts and other charts over time",
    "description": "Sparkline � a Plotly-style chart (Line charts and other charts over time) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "line",
        "name": "Line",
        "x": [
          "Jan",
          "Feb",
          "Mar",
          "Apr",
          "May",
          "Jun",
          "Jul",
          "Aug"
        ],
        "y": [
          10,
          12,
          11,
          14,
          13,
          16,
          15,
          18
        ]
      }
    ]
  },
  {
    "id": "calendar-heatmap",
    "title": "Calendar heatmap",
    "group": "Line charts and other charts over time",
    "description": "Calendar heatmap � a Plotly-style chart (Line charts and other charts over time) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "heatmap",
        "name": "Matrix",
        "matrix": [
          [
            0.2,
            0.4,
            0.1,
            0.6
          ],
          [
            0.5,
            0.3,
            0.8,
            0.2
          ],
          [
            0.1,
            0.7,
            0.4,
            0.5
          ]
        ],
        "rowLabels": [
          "A",
          "B",
          "C",
          "D"
        ],
        "colLabels": [
          "A",
          "B",
          "C",
          "D"
        ]
      }
    ]
  },
  {
    "id": "cohort-retention-heatmap",
    "title": "Cohort retention heatmap",
    "group": "Line charts and other charts over time",
    "description": "Cohort retention heatmap � a Plotly-style chart (Line charts and other charts over time) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "heatmap",
        "name": "Matrix",
        "matrix": [
          [
            100,
            80,
            65,
            50
          ],
          [
            100,
            75,
            60,
            0
          ],
          [
            100,
            82,
            0,
            0
          ],
          [
            100,
            0,
            0,
            0
          ]
        ],
        "rowLabels": [
          "A",
          "B",
          "C",
          "D"
        ],
        "colLabels": [
          "A",
          "B",
          "C",
          "D"
        ]
      }
    ]
  },
  {
    "id": "latency-heatmap",
    "title": "Latency heatmap",
    "group": "Line charts and other charts over time",
    "description": "Latency heatmap � a Plotly-style chart (Line charts and other charts over time) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "heatmap",
        "name": "Matrix",
        "matrix": [
          [
            5,
            12,
            30,
            80
          ],
          [
            4,
            10,
            25,
            70
          ],
          [
            3,
            8,
            18,
            60
          ]
        ],
        "rowLabels": [
          "A",
          "B",
          "C",
          "D"
        ],
        "colLabels": [
          "A",
          "B",
          "C",
          "D"
        ]
      }
    ]
  },
  {
    "id": "gantt",
    "title": "Gantt chart",
    "group": "Line charts and other charts over time",
    "description": "Gantt chart � a Plotly-style chart (Line charts and other charts over time) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "gantt",
        "name": "Schedule",
        "y": [
          4,
          6,
          5,
          3
        ],
        "lower": [
          0,
          2,
          5,
          9
        ],
        "labels": [
          "Plan",
          "Build",
          "Test",
          "Ship"
        ]
      }
    ]
  },
  {
    "id": "burn-down",
    "title": "Burn-down chart",
    "group": "Line charts and other charts over time",
    "description": "Burn-down chart � a Plotly-style chart (Line charts and other charts over time) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "line",
        "name": "Line",
        "x": [
          "W1",
          "W2",
          "W3",
          "W4"
        ],
        "y": [
          100,
          75,
          45,
          10
        ]
      },
      {
        "type": "line",
        "name": "Ideal",
        "x": [
          "W1",
          "W2",
          "W3",
          "W4"
        ],
        "y": [
          100,
          70,
          40,
          10
        ]
      }
    ]
  },
  {
    "id": "cumulative-flow",
    "title": "Cumulative flow diagram",
    "group": "Line charts and other charts over time",
    "description": "Cumulative flow diagram � a Plotly-style chart (Line charts and other charts over time) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "area",
        "name": "Done",
        "x": [
          "Jan",
          "Feb",
          "Mar",
          "Apr",
          "May",
          "Jun",
          "Jul",
          "Aug"
        ],
        "y": [
          10,
          15,
          22,
          30
        ]
      },
      {
        "type": "area",
        "name": "Doing",
        "x": [
          "Jan",
          "Feb",
          "Mar",
          "Apr",
          "May",
          "Jun",
          "Jul",
          "Aug"
        ],
        "y": [
          5,
          8,
          10,
          9
        ]
      }
    ]
  },
  {
    "id": "scatter",
    "title": "Scatter plot",
    "group": "Relationships between numbers",
    "description": "Scatter plot � a Plotly-style chart (Relationships between numbers) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "scatter",
        "name": "Scatter",
        "x": [
          1,
          2,
          3,
          4,
          5,
          6,
          7,
          8
        ],
        "y": [
          12,
          18,
          15,
          24,
          21,
          30,
          27,
          36
        ]
      }
    ]
  },
  {
    "id": "regression",
    "title": "Regression plot",
    "group": "Relationships between numbers",
    "description": "Regression plot � a Plotly-style chart (Relationships between numbers) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "regression",
        "name": "Fit",
        "x": [
          1,
          2,
          3,
          4,
          5,
          6,
          7,
          8
        ],
        "y": [
          12,
          18,
          15,
          24,
          21,
          30,
          27,
          36
        ]
      }
    ]
  },
  {
    "id": "bubble",
    "title": "Bubble chart",
    "group": "Relationships between numbers",
    "description": "Bubble chart � a Plotly-style chart (Relationships between numbers) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "scatter",
        "name": "Scatter",
        "x": [
          1,
          2,
          3,
          4,
          5,
          6,
          7,
          8
        ],
        "y": [
          12,
          18,
          15,
          24,
          21,
          30,
          27,
          36
        ],
        "sizes": [
          30,
          50,
          70,
          40,
          90,
          60,
          80,
          45
        ]
      }
    ]
  },
  {
    "id": "scatter-plot-matrix",
    "title": "Scatter plot matrix",
    "group": "Relationships between numbers",
    "description": "Scatter plot matrix � a Plotly-style chart (Relationships between numbers) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "splom",
        "name": "Splom",
        "matrix": [
          [
            0.2,
            0.4,
            0.6
          ],
          [
            0.3,
            0.7,
            0.5
          ],
          [
            0.1,
            0.5,
            0.8
          ]
        ],
        "labels": [
          "A",
          "B",
          "C"
        ]
      }
    ]
  },
  {
    "id": "parallel-coordinates",
    "title": "Parallel coordinates plot",
    "group": "Relationships between numbers",
    "description": "Parallel coordinates plot � a Plotly-style chart (Relationships between numbers) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "parcoords",
        "name": "Parcoords",
        "matrix": [
          [
            0.2,
            0.4,
            0.6
          ],
          [
            0.3,
            0.7,
            0.5
          ],
          [
            0.1,
            0.5,
            0.8
          ]
        ],
        "labels": [
          "A",
          "B",
          "C"
        ]
      }
    ]
  },
  {
    "id": "marginal",
    "title": "Marginal plot",
    "group": "Relationships between numbers",
    "description": "Marginal plot � a Plotly-style chart (Relationships between numbers) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "scatter",
        "name": "Scatter",
        "x": [
          1,
          2,
          3,
          4,
          5,
          6,
          7,
          8
        ],
        "y": [
          12,
          18,
          15,
          24,
          21,
          30,
          27,
          36
        ]
      }
    ]
  },
  {
    "id": "heatmap",
    "title": "Heatmap",
    "group": "Relationships between numbers",
    "description": "Heatmap � a Plotly-style chart (Relationships between numbers) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "heatmap",
        "name": "Matrix",
        "matrix": [
          [
            1,
            0.6,
            -0.2,
            0.4
          ],
          [
            0.6,
            1,
            0.3,
            -0.1
          ],
          [
            -0.2,
            0.3,
            1,
            0.5
          ],
          [
            0.4,
            -0.1,
            0.5,
            1
          ]
        ],
        "rowLabels": [
          "A",
          "B",
          "C",
          "D"
        ],
        "colLabels": [
          "A",
          "B",
          "C",
          "D"
        ]
      }
    ]
  },
  {
    "id": "correlation-matrix",
    "title": "Correlation matrix plot",
    "group": "Relationships between numbers",
    "description": "Correlation matrix plot � a Plotly-style chart (Relationships between numbers) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "heatmap",
        "name": "Matrix",
        "matrix": [
          [
            1,
            0.6,
            -0.2,
            0.4
          ],
          [
            0.6,
            1,
            0.3,
            -0.1
          ],
          [
            -0.2,
            0.3,
            1,
            0.5
          ],
          [
            0.4,
            -0.1,
            0.5,
            1
          ]
        ],
        "rowLabels": [
          "A",
          "B",
          "C",
          "D"
        ],
        "colLabels": [
          "A",
          "B",
          "C",
          "D"
        ]
      }
    ]
  },
  {
    "id": "3d-scatter",
    "title": "3D scatter plot",
    "group": "Relationships between numbers",
    "description": "3D scatter plot � a Plotly-style chart (Relationships between numbers) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "scatter3d",
        "name": "Points",
        "x": [
          1,
          2,
          3,
          4,
          5,
          6,
          7,
          8
        ],
        "y": [
          12,
          18,
          15,
          24,
          21,
          30,
          27,
          36
        ],
        "z": [
          3,
          6,
          4,
          8,
          7,
          10,
          9,
          12
        ]
      }
    ]
  },
  {
    "id": "image-plot",
    "title": "Image plot (imshow)",
    "group": "Relationships between numbers",
    "description": "Image plot (imshow) � a Plotly-style chart (Relationships between numbers) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "image",
        "name": "Image",
        "matrix": [
          [
            0.2,
            0.4,
            0.6
          ],
          [
            0.3,
            0.7,
            0.5
          ],
          [
            0.1,
            0.5,
            0.8
          ]
        ],
        "labels": [
          "A",
          "B",
          "C"
        ]
      }
    ]
  },
  {
    "id": "3d-surface",
    "title": "3D surface plot",
    "group": "Relationships between numbers",
    "description": "3D surface plot � a Plotly-style chart (Relationships between numbers) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "surface",
        "name": "Surface",
        "matrix": [
          [
            0.2,
            0.4,
            0.6
          ],
          [
            0.3,
            0.7,
            0.5
          ],
          [
            0.1,
            0.5,
            0.8
          ]
        ],
        "x": [
          0,
          1,
          2
        ],
        "y": [
          0,
          1,
          2
        ]
      }
    ]
  },
  {
    "id": "isosurface",
    "title": "Isosurface and volume plot",
    "group": "Relationships between numbers",
    "description": "Isosurface and volume plot � a Plotly-style chart (Relationships between numbers) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "isosurface",
        "name": "Isosurface",
        "matrix": [
          [
            0.2,
            0.4,
            0.6
          ],
          [
            0.3,
            0.7,
            0.5
          ],
          [
            0.1,
            0.5,
            0.8
          ]
        ],
        "labels": [
          "A",
          "B",
          "C"
        ]
      }
    ]
  },
  {
    "id": "choropleth-map",
    "title": "Choropleth map",
    "group": "Maps and directions",
    "description": "Choropleth map � a Plotly-style chart (Maps and directions) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "choropleth",
        "name": "By region",
        "labels": [
          "USA",
          "CHN",
          "DEU",
          "JPN"
        ],
        "values": [
          30,
          24,
          18,
          16
        ]
      }
    ]
  },
  {
    "id": "bubble-map",
    "title": "Bubble map",
    "group": "Maps and directions",
    "description": "Bubble map � a Plotly-style chart (Maps and directions) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "scattergeo",
        "name": "Cities",
        "x": [
          -74,
          -0.1,
          139.7,
          2.3
        ],
        "y": [
          40.7,
          51.5,
          35.7,
          48.8
        ],
        "labels": [
          "NY",
          "London",
          "Tokyo",
          "Paris"
        ]
      }
    ]
  },
  {
    "id": "scatter-map",
    "title": "Scatter map",
    "group": "Maps and directions",
    "description": "Scatter map � a Plotly-style chart (Maps and directions) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "scattergeo",
        "name": "Cities",
        "x": [
          -74,
          -0.1,
          139.7,
          2.3
        ],
        "y": [
          40.7,
          51.5,
          35.7,
          48.8
        ],
        "labels": [
          "NY",
          "London",
          "Tokyo",
          "Paris"
        ]
      }
    ]
  },
  {
    "id": "density-map",
    "title": "Density map",
    "group": "Maps and directions",
    "description": "Density map � a Plotly-style chart (Maps and directions) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "densitymap",
        "name": "Densitymap",
        "x": [
          1,
          2,
          3,
          4,
          5,
          6,
          7,
          8
        ],
        "y": [
          12,
          18,
          15,
          24,
          21,
          30,
          27,
          36
        ],
        "labels": [
          "NY",
          "London",
          "Tokyo",
          "Paris"
        ]
      }
    ]
  },
  {
    "id": "contour",
    "title": "Contour plot",
    "group": "Maps and directions",
    "description": "Contour plot � a Plotly-style chart (Maps and directions) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "contour",
        "name": "Contour",
        "matrix": [
          [
            0.2,
            0.4,
            0.6
          ],
          [
            0.3,
            0.7,
            0.5
          ],
          [
            0.1,
            0.5,
            0.8
          ]
        ],
        "labels": [
          "A",
          "B",
          "C"
        ]
      }
    ]
  },
  {
    "id": "vector-field",
    "title": "Vector field plot",
    "group": "Maps and directions",
    "description": "Vector field plot � a Plotly-style chart (Maps and directions) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "quiver",
        "name": "Field",
        "x": [
          1,
          2,
          3,
          4,
          5,
          6,
          7,
          8
        ],
        "y": [
          12,
          18,
          15,
          24,
          21,
          30,
          27,
          36
        ],
        "lower": [
          1,
          -1,
          1,
          -1,
          1,
          -1,
          1,
          -1
        ],
        "upper": [
          2,
          1,
          -1,
          2,
          -2,
          1,
          -1,
          2
        ]
      }
    ]
  },
  {
    "id": "polar",
    "title": "Polar chart",
    "group": "Maps and directions",
    "description": "Polar chart � a Plotly-style chart (Maps and directions) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "barpolar",
        "name": "Rose",
        "labels": [
          "N",
          "E",
          "S",
          "W",
          "NE",
          "SE"
        ],
        "values": [
          4,
          3,
          2,
          5,
          2,
          3
        ]
      }
    ]
  },
  {
    "id": "sankey",
    "title": "Sankey diagram",
    "group": "Flows, stages and networks",
    "description": "Sankey diagram � a Plotly-style chart (Flows, stages and networks) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "sankey",
        "name": "Flows",
        "labels": [
          "Source",
          "A",
          "B",
          "Sink"
        ],
        "sources": [
          0,
          0,
          1,
          2
        ],
        "targets": [
          1,
          2,
          3,
          3
        ],
        "weights": [
          10,
          6,
          8,
          4
        ]
      }
    ]
  },
  {
    "id": "parallel-categories",
    "title": "Parallel categories diagram",
    "group": "Flows, stages and networks",
    "description": "Parallel categories diagram � a Plotly-style chart (Flows, stages and networks) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "parcats",
        "name": "Parcats",
        "matrix": [
          [
            0,
            1,
            0,
            1
          ],
          [
            1,
            1,
            0,
            0
          ],
          [
            0,
            0,
            1,
            1
          ]
        ],
        "labels": [
          "A",
          "B",
          "C"
        ]
      }
    ]
  },
  {
    "id": "chord",
    "title": "Chord diagram",
    "group": "Flows, stages and networks",
    "description": "Chord diagram � a Plotly-style chart (Flows, stages and networks) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "chord",
        "name": "Chord",
        "labels": [
          "A",
          "B",
          "C",
          "D"
        ],
        "sources": [
          0,
          1,
          2
        ],
        "targets": [
          1,
          2,
          3
        ],
        "weights": [
          4,
          6,
          3
        ]
      }
    ]
  },
  {
    "id": "funnel",
    "title": "Funnel chart",
    "group": "Flows, stages and networks",
    "description": "Funnel chart � a Plotly-style chart (Flows, stages and networks) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "funnel",
        "name": "Funnel",
        "labels": [
          "A",
          "B",
          "C",
          "D"
        ],
        "values": [
          38,
          26,
          21,
          15
        ]
      }
    ]
  },
  {
    "id": "network-graph",
    "title": "Network graph",
    "group": "Flows, stages and networks",
    "description": "Network graph � a Plotly-style chart (Flows, stages and networks) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "network",
        "name": "Network",
        "labels": [
          "A",
          "B",
          "C",
          "D"
        ],
        "sources": [
          0,
          1,
          2
        ],
        "targets": [
          1,
          2,
          3
        ],
        "weights": [
          4,
          6,
          3
        ]
      }
    ]
  },
  {
    "id": "kpi-card",
    "title": "KPI card",
    "group": "Single numbers",
    "description": "KPI card � a Plotly-style chart (Single numbers) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "kpi",
        "name": "Kpi",
        "x": [
          "Jan",
          "Feb",
          "Mar",
          "Apr",
          "May",
          "Jun",
          "Jul",
          "Aug"
        ],
        "y": [
          12,
          18,
          15,
          24,
          21,
          30,
          27,
          36
        ]
      }
    ]
  },
  {
    "id": "gauge",
    "title": "Gauge chart",
    "group": "Single numbers",
    "description": "Gauge chart � a Plotly-style chart (Single numbers) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "kpi",
        "name": "Gauge",
        "x": [
          "Jan",
          "Feb",
          "Mar",
          "Apr",
          "May",
          "Jun",
          "Jul",
          "Aug"
        ],
        "y": [
          72
        ],
        "label": "Confidence"
      }
    ]
  },
  {
    "id": "bullet",
    "title": "Bullet chart",
    "group": "Single numbers",
    "description": "Bullet chart � a Plotly-style chart (Single numbers) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "bar",
        "name": "Bar",
        "x": [
          "Jan",
          "Feb",
          "Mar",
          "Apr",
          "May",
          "Jun",
          "Jul",
          "Aug"
        ],
        "y": [
          72
        ]
      },
      {
        "type": "rule",
        "name": "Reference",
        "y": [
          90
        ],
        "label": "target"
      }
    ]
  },
  {
    "id": "decline-curve",
    "title": "Decline curve",
    "group": "Energy, oil and gas charts",
    "description": "Decline curve � a Plotly-style chart (Energy, oil and gas charts) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "line",
        "name": "Line",
        "x": [
          1,
          2,
          3,
          4,
          5,
          6
        ],
        "y": [
          100,
          80,
          65,
          52,
          42,
          34
        ]
      }
    ]
  },
  {
    "id": "type-curve",
    "title": "Type curve",
    "group": "Energy, oil and gas charts",
    "description": "Type curve � a Plotly-style chart (Energy, oil and gas charts) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "line",
        "name": "Line",
        "x": [
          1,
          2,
          3,
          4,
          5
        ],
        "y": [
          10,
          20,
          28,
          34,
          38
        ]
      }
    ]
  },
  {
    "id": "duck-curve",
    "title": "Duck curve",
    "group": "Energy, oil and gas charts",
    "description": "Duck curve � a Plotly-style chart (Energy, oil and gas charts) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "line",
        "name": "Line",
        "x": [
          0,
          4,
          8,
          12,
          16,
          20
        ],
        "y": [
          30,
          35,
          28,
          12,
          38,
          42
        ]
      }
    ]
  },
  {
    "id": "load-duration",
    "title": "Load duration curve",
    "group": "Energy, oil and gas charts",
    "description": "Load duration curve � a Plotly-style chart (Energy, oil and gas charts) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "line",
        "name": "Line",
        "x": [
          0,
          20,
          40,
          60,
          80,
          100
        ],
        "y": [
          100,
          85,
          70,
          55,
          40,
          25
        ]
      }
    ]
  },
  {
    "id": "well-log",
    "title": "Well log plot",
    "group": "Energy, oil and gas charts",
    "description": "Well log plot � a Plotly-style chart (Energy, oil and gas charts) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "line",
        "name": "Line",
        "x": [
          12,
          18,
          15,
          24,
          21,
          30,
          27,
          36
        ],
        "y": [
          0,
          1,
          2,
          3,
          4,
          5,
          6,
          7
        ]
      }
    ]
  },
  {
    "id": "striplog",
    "title": "Striplog",
    "group": "Energy, oil and gas charts",
    "description": "Striplog � a Plotly-style chart (Energy, oil and gas charts) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "heatmap",
        "name": "Matrix",
        "matrix": [
          [
            1,
            2,
            3
          ],
          [
            2,
            3,
            1
          ],
          [
            3,
            1,
            2
          ]
        ],
        "rowLabels": [
          "A",
          "B",
          "C",
          "D"
        ],
        "colLabels": [
          "A",
          "B",
          "C",
          "D"
        ]
      }
    ]
  },
  {
    "id": "neutron-density",
    "title": "Neutron-density crossplot",
    "group": "Energy, oil and gas charts",
    "description": "Neutron-density crossplot � a Plotly-style chart (Energy, oil and gas charts) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "scatter",
        "name": "Scatter",
        "x": [
          1,
          2,
          3,
          4,
          5,
          6,
          7,
          8
        ],
        "y": [
          12,
          18,
          15,
          24,
          21,
          30,
          27,
          36
        ]
      }
    ]
  },
  {
    "id": "ragone",
    "title": "Ragone plot",
    "group": "Energy, oil and gas charts",
    "description": "Ragone plot � a Plotly-style chart (Energy, oil and gas charts) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "scatter",
        "name": "Scatter",
        "x": [
          1,
          2,
          3,
          4,
          5,
          6,
          7,
          8
        ],
        "y": [
          12,
          18,
          15,
          24,
          21,
          30,
          27,
          36
        ]
      }
    ]
  },
  {
    "id": "candlestick",
    "title": "Candlestick chart",
    "group": "Finance charts",
    "description": "Candlestick chart � a Plotly-style chart (Finance charts) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "candlestick",
        "name": "Price",
        "x": [
          "Jan",
          "Feb",
          "Mar",
          "Apr"
        ],
        "matrix": [
          [
            128.4,
            130.8,
            127.2,
            130.1
          ],
          [
            130.1,
            132.2,
            129.4,
            131.6
          ],
          [
            131.6,
            133.1,
            130.2,
            130.8
          ],
          [
            130.8,
            134.4,
            130.5,
            133.8
          ]
        ]
      }
    ]
  },
  {
    "id": "ohlc",
    "title": "OHLC chart",
    "group": "Finance charts",
    "description": "OHLC chart � a Plotly-style chart (Finance charts) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "candlestick",
        "name": "OHLC",
        "x": [
          "Jan",
          "Feb",
          "Mar",
          "Apr"
        ],
        "matrix": [
          [
            128.4,
            130.8,
            127.2,
            130.1
          ],
          [
            130.1,
            132.2,
            129.4,
            131.6
          ],
          [
            131.6,
            133.1,
            130.2,
            130.8
          ],
          [
            130.8,
            134.4,
            130.5,
            133.8
          ]
        ]
      }
    ]
  },
  {
    "id": "depth-chart",
    "title": "Depth chart",
    "group": "Finance charts",
    "description": "Depth chart � a Plotly-style chart (Finance charts) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "area",
        "name": "Area",
        "x": [
          "Jan",
          "Feb",
          "Mar",
          "Apr",
          "May",
          "Jun",
          "Jul",
          "Aug"
        ],
        "y": [
          10,
          8,
          6,
          4,
          2
        ]
      },
      {
        "type": "area",
        "name": "Bids",
        "x": [
          "Jan",
          "Feb",
          "Mar",
          "Apr",
          "May",
          "Jun",
          "Jul",
          "Aug"
        ],
        "y": [
          2,
          4,
          6,
          8,
          10
        ]
      }
    ]
  },
  {
    "id": "yield-curve",
    "title": "Yield curve",
    "group": "Finance charts",
    "description": "Yield curve � a Plotly-style chart (Finance charts) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "line",
        "name": "Line",
        "x": [
          "3M",
          "1Y",
          "2Y",
          "5Y",
          "10Y"
        ],
        "y": [
          4.2,
          4,
          3.8,
          3.9,
          4.1
        ]
      }
    ]
  },
  {
    "id": "futures-curve",
    "title": "Futures curve",
    "group": "Finance charts",
    "description": "Futures curve � a Plotly-style chart (Finance charts) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "line",
        "name": "Line",
        "x": [
          "M1",
          "M2",
          "M3",
          "M4",
          "M6"
        ],
        "y": [
          100,
          101,
          102.5,
          103,
          105
        ]
      }
    ]
  },
  {
    "id": "volatility-surface",
    "title": "Volatility surface",
    "group": "Finance charts",
    "description": "Volatility surface � a Plotly-style chart (Finance charts) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "surface",
        "name": "Surface",
        "matrix": [
          [
            0.2,
            0.4,
            0.6
          ],
          [
            0.3,
            0.7,
            0.5
          ],
          [
            0.1,
            0.5,
            0.8
          ]
        ],
        "x": [
          0,
          1,
          2
        ],
        "y": [
          0,
          1,
          2
        ]
      }
    ]
  },
  {
    "id": "efficient-frontier",
    "title": "Efficient frontier",
    "group": "Finance charts",
    "description": "Efficient frontier � a Plotly-style chart (Finance charts) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "scatter",
        "name": "Scatter",
        "x": [
          1,
          2,
          3,
          4,
          5,
          6,
          7,
          8
        ],
        "y": [
          12,
          18,
          15,
          24,
          21,
          30,
          27,
          36
        ]
      },
      {
        "type": "line",
        "name": "Line",
        "x": [
          0.1,
          0.4,
          0.7
        ],
        "y": [
          0.05,
          0.09,
          0.15
        ]
      }
    ]
  },
  {
    "id": "drawdown",
    "title": "Drawdown chart",
    "group": "Finance charts",
    "description": "Drawdown chart � a Plotly-style chart (Finance charts) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "area",
        "name": "Area",
        "x": [
          "Jan",
          "Feb",
          "Mar",
          "Apr",
          "May",
          "Jun",
          "Jul",
          "Aug"
        ],
        "y": [
          0,
          -2,
          -5,
          -3,
          -8,
          -6,
          -1,
          0
        ]
      }
    ]
  },
  {
    "id": "periodic-table-returns",
    "title": "Periodic table of investment returns",
    "group": "Finance charts",
    "description": "Periodic table of investment returns � a Plotly-style chart (Finance charts) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "heatmap",
        "name": "Matrix",
        "matrix": [
          [
            10,
            -4,
            8,
            2
          ],
          [
            6,
            3,
            -2,
            9
          ],
          [
            -5,
            12,
            4,
            1
          ]
        ],
        "rowLabels": [
          "A",
          "B",
          "C",
          "D"
        ],
        "colLabels": [
          "A",
          "B",
          "C",
          "D"
        ]
      }
    ]
  },
  {
    "id": "tornado",
    "title": "Tornado chart",
    "group": "Finance charts",
    "description": "Tornado chart � a Plotly-style chart (Finance charts) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "bar",
        "name": "Low",
        "x": [
          "Jan",
          "Feb",
          "Mar",
          "Apr",
          "May",
          "Jun",
          "Jul",
          "Aug"
        ],
        "y": [
          -4,
          -6,
          -3,
          -2
        ]
      },
      {
        "type": "bar",
        "name": "High",
        "x": [
          "Jan",
          "Feb",
          "Mar",
          "Apr",
          "May",
          "Jun",
          "Jul",
          "Aug"
        ],
        "y": [
          4,
          6,
          3,
          2
        ]
      }
    ]
  },
  {
    "id": "loss-development-triangle",
    "title": "Loss development triangle",
    "group": "Finance charts",
    "description": "Loss development triangle � a Plotly-style chart (Finance charts) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "heatmap",
        "name": "Matrix",
        "matrix": [
          [
            100,
            120,
            135,
            150
          ],
          [
            98,
            118,
            130,
            0
          ],
          [
            105,
            125,
            0,
            0
          ],
          [
            110,
            0,
            0,
            0
          ]
        ],
        "rowLabels": [
          "A",
          "B",
          "C",
          "D"
        ],
        "colLabels": [
          "A",
          "B",
          "C",
          "D"
        ]
      }
    ]
  },
  {
    "id": "forest-plot",
    "title": "Forest plot",
    "group": "Pharma, clinical and lab charts",
    "description": "Forest plot � a Plotly-style chart (Pharma, clinical and lab charts) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "errorbar",
        "name": "Estimate",
        "x": [
          1,
          2,
          3,
          4,
          5,
          6,
          7,
          8
        ],
        "y": [
          12,
          18,
          15,
          24,
          21,
          30,
          27,
          36
        ],
        "lower": [
          10,
          16,
          13,
          22,
          19,
          28,
          25,
          34
        ],
        "upper": [
          14,
          20,
          17,
          26,
          23,
          32,
          29,
          38
        ]
      }
    ]
  },
  {
    "id": "kaplan-meier",
    "title": "Kaplan-Meier curve",
    "group": "Pharma, clinical and lab charts",
    "description": "Kaplan-Meier curve � a Plotly-style chart (Pharma, clinical and lab charts) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "line",
        "name": "Line",
        "x": [
          0,
          2,
          4,
          6,
          8,
          10
        ],
        "y": [
          100,
          90,
          78,
          72,
          65,
          60
        ]
      }
    ]
  },
  {
    "id": "swimmer-plot",
    "title": "Swimmer plot",
    "group": "Pharma, clinical and lab charts",
    "description": "Swimmer plot � a Plotly-style chart (Pharma, clinical and lab charts) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "gantt",
        "name": "Schedule",
        "y": [
          4,
          6,
          5,
          3
        ],
        "lower": [
          0,
          2,
          5,
          9
        ],
        "labels": [
          "Plan",
          "Build",
          "Test",
          "Ship"
        ]
      }
    ]
  },
  {
    "id": "tumor-waterfall",
    "title": "Tumor waterfall plot",
    "group": "Pharma, clinical and lab charts",
    "description": "Tumor waterfall plot � a Plotly-style chart (Pharma, clinical and lab charts) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "waterfall",
        "name": "Waterfall",
        "x": [
          "Jan",
          "Feb",
          "Mar",
          "Apr",
          "May",
          "Jun",
          "Jul",
          "Aug"
        ],
        "y": [
          25,
          18,
          10,
          -5,
          -12,
          -20,
          -30
        ]
      }
    ]
  },
  {
    "id": "dose-response",
    "title": "Dose-response curve",
    "group": "Pharma, clinical and lab charts",
    "description": "Dose-response curve � a Plotly-style chart (Pharma, clinical and lab charts) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "line",
        "name": "Line",
        "x": [
          0.1,
          1,
          10,
          100
        ],
        "y": [
          5,
          20,
          55,
          80
        ]
      }
    ]
  },
  {
    "id": "pk-curve",
    "title": "Concentration-time curve",
    "group": "Pharma, clinical and lab charts",
    "description": "Concentration-time curve � a Plotly-style chart (Pharma, clinical and lab charts) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "line",
        "name": "Line",
        "x": [
          0,
          1,
          2,
          4,
          8,
          12,
          24
        ],
        "y": [
          0,
          40,
          55,
          35,
          18,
          9,
          4
        ]
      }
    ]
  },
  {
    "id": "volcano-plot",
    "title": "Volcano plot",
    "group": "Pharma, clinical and lab charts",
    "description": "Volcano plot � a Plotly-style chart (Pharma, clinical and lab charts) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "scatter",
        "name": "Scatter",
        "x": [
          1,
          2,
          3,
          4,
          5,
          6,
          7,
          8
        ],
        "y": [
          12,
          18,
          15,
          24,
          21,
          30,
          27,
          36
        ]
      }
    ]
  },
  {
    "id": "manhattan-plot",
    "title": "Manhattan plot",
    "group": "Pharma, clinical and lab charts",
    "description": "Manhattan plot � a Plotly-style chart (Pharma, clinical and lab charts) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "scatter",
        "name": "Scatter",
        "x": [
          1,
          2,
          3,
          4,
          5,
          6,
          7,
          8,
          1,
          2,
          3,
          4,
          5,
          6,
          7,
          8,
          1,
          2,
          3,
          4,
          5,
          6,
          7,
          8,
          1,
          2,
          3,
          4,
          5,
          6,
          7,
          8
        ],
        "y": [
          1,
          3,
          2,
          8,
          4,
          2,
          6,
          3,
          1,
          3,
          2,
          8,
          4,
          2,
          6,
          3,
          1,
          3,
          2,
          8,
          4,
          2,
          6,
          3,
          1,
          3,
          2,
          8,
          4,
          2,
          6,
          3
        ]
      }
    ]
  },
  {
    "id": "roc-curve",
    "title": "Receiver operating characteristic (ROC) curve",
    "group": "Pharma, clinical and lab charts",
    "description": "Receiver operating characteristic (ROC) curve � a Plotly-style chart (Pharma, clinical and lab charts) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "line",
        "name": "Line",
        "x": [
          0,
          0.1,
          0.3,
          0.6,
          1
        ],
        "y": [
          0,
          0.5,
          0.75,
          0.9,
          1
        ]
      }
    ]
  },
  {
    "id": "growth-chart",
    "title": "Growth chart",
    "group": "Pharma, clinical and lab charts",
    "description": "Growth chart � a Plotly-style chart (Pharma, clinical and lab charts) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "line",
        "name": "Line",
        "x": [
          1,
          2,
          3,
          4,
          5
        ],
        "y": [
          50,
          54,
          58,
          63,
          68
        ]
      }
    ]
  },
  {
    "id": "audiogram",
    "title": "Audiogram",
    "group": "Pharma, clinical and lab charts",
    "description": "Audiogram � a Plotly-style chart (Pharma, clinical and lab charts) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "line",
        "name": "Line",
        "x": [
          250,
          500,
          1000,
          2000,
          4000
        ],
        "y": [
          10,
          15,
          20,
          35,
          55
        ]
      }
    ]
  },
  {
    "id": "bland-altman",
    "title": "Bland-Altman plot",
    "group": "Pharma, clinical and lab charts",
    "description": "Bland-Altman plot � a Plotly-style chart (Pharma, clinical and lab charts) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "scatter",
        "name": "Scatter",
        "x": [
          1,
          2,
          3,
          4,
          5,
          6,
          7,
          8
        ],
        "y": [
          12,
          18,
          15,
          24,
          21,
          30,
          27,
          36
        ]
      },
      {
        "type": "rule",
        "name": "Reference",
        "y": [
          2
        ],
        "label": "bias"
      }
    ]
  },
  {
    "id": "levey-jennings",
    "title": "Levey-Jennings chart",
    "group": "Pharma, clinical and lab charts",
    "description": "Levey-Jennings chart � a Plotly-style chart (Pharma, clinical and lab charts) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "line",
        "name": "Line",
        "x": [
          "Jan",
          "Feb",
          "Mar",
          "Apr",
          "May",
          "Jun",
          "Jul",
          "Aug"
        ],
        "y": [
          10,
          11,
          9,
          12,
          10,
          13,
          11,
          10
        ]
      },
      {
        "type": "rule",
        "name": "Reference",
        "y": [
          12.5
        ],
        "label": "+2SD"
      }
    ]
  },
  {
    "id": "chromatogram",
    "title": "Chromatogram",
    "group": "Pharma, clinical and lab charts",
    "description": "Chromatogram � a Plotly-style chart (Pharma, clinical and lab charts) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "line",
        "name": "Line",
        "x": [
          0,
          1,
          2,
          3,
          4,
          5
        ],
        "y": [
          1,
          2,
          8,
          3,
          2,
          1
        ]
      }
    ]
  },
  {
    "id": "mass-spectrum",
    "title": "Mass spectrum",
    "group": "Pharma, clinical and lab charts",
    "description": "Mass spectrum � a Plotly-style chart (Pharma, clinical and lab charts) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "stem",
        "name": "Stem",
        "x": [
          50,
          60,
          70,
          80,
          90,
          100
        ],
        "y": [
          10,
          25,
          100,
          45,
          20,
          15
        ]
      }
    ]
  },
  {
    "id": "control-chart",
    "title": "Control chart",
    "group": "Science and engineering charts",
    "description": "Control chart � a Plotly-style chart (Science and engineering charts) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "line",
        "name": "Line",
        "x": [
          "Jan",
          "Feb",
          "Mar",
          "Apr",
          "May",
          "Jun",
          "Jul",
          "Aug"
        ],
        "y": [
          10,
          11,
          9,
          12,
          10,
          13,
          11,
          10
        ]
      },
      {
        "type": "rule",
        "name": "Reference",
        "y": [
          13
        ],
        "label": "UCL"
      }
    ]
  },
  {
    "id": "bode-plot",
    "title": "Bode plot",
    "group": "Science and engineering charts",
    "description": "Bode plot � a Plotly-style chart (Science and engineering charts) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "line",
        "name": "Line",
        "x": [
          0.1,
          1,
          10,
          100
        ],
        "y": [
          0,
          -20,
          -40,
          -60
        ]
      },
      {
        "type": "line",
        "name": "Phase",
        "x": [
          0.1,
          1,
          10,
          100
        ],
        "y": [
          -10,
          -45,
          -80,
          -90
        ]
      }
    ]
  },
  {
    "id": "nyquist-plot",
    "title": "Nyquist plot",
    "group": "Science and engineering charts",
    "description": "Nyquist plot � a Plotly-style chart (Science and engineering charts) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "line",
        "name": "Line",
        "x": [
          1,
          0.5,
          0,
          -0.5,
          -1
        ],
        "y": [
          0,
          0.5,
          1,
          0.5,
          0
        ]
      }
    ]
  },
  {
    "id": "spectrogram",
    "title": "Spectrogram",
    "group": "Science and engineering charts",
    "description": "Spectrogram � a Plotly-style chart (Science and engineering charts) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "heatmap",
        "name": "Matrix",
        "matrix": [
          [
            2,
            4,
            8,
            4
          ],
          [
            1,
            3,
            6,
            3
          ],
          [
            0.5,
            2,
            4,
            2
          ]
        ],
        "rowLabels": [
          "A",
          "B",
          "C",
          "D"
        ],
        "colLabels": [
          "A",
          "B",
          "C",
          "D"
        ]
      }
    ]
  },
  {
    "id": "smith-chart",
    "title": "Smith chart",
    "group": "Science and engineering charts",
    "description": "Smith chart � a Plotly-style chart (Science and engineering charts) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "line",
        "name": "Line",
        "x": [
          0.2,
          0.5,
          0.8,
          0.5,
          0.2
        ],
        "y": [
          0.1,
          0.3,
          0.1,
          -0.3,
          -0.1
        ]
      }
    ]
  },
  {
    "id": "carpet-plot",
    "title": "Carpet plot",
    "group": "Science and engineering charts",
    "description": "Carpet plot � a Plotly-style chart (Science and engineering charts) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "carpet",
        "name": "Carpet",
        "x": [
          "Jan",
          "Feb",
          "Mar",
          "Apr",
          "May",
          "Jun",
          "Jul",
          "Aug"
        ],
        "y": [
          12,
          18,
          15,
          24,
          21,
          30,
          27,
          36
        ]
      }
    ]
  },
  {
    "id": "psychrometric",
    "title": "Psychrometric chart",
    "group": "Science and engineering charts",
    "description": "Psychrometric chart � a Plotly-style chart (Science and engineering charts) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "line",
        "name": "Line",
        "x": [
          10,
          20,
          30,
          40
        ],
        "y": [
          5,
          10,
          18,
          28
        ]
      }
    ]
  },
  {
    "id": "moody-diagram",
    "title": "Moody diagram",
    "group": "Science and engineering charts",
    "description": "Moody diagram � a Plotly-style chart (Science and engineering charts) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "line",
        "name": "Line",
        "x": [
          1000,
          10000,
          100000
        ],
        "y": [
          0.05,
          0.03,
          0.02
        ]
      }
    ]
  },
  {
    "id": "stress-strain",
    "title": "Stress-strain curve",
    "group": "Science and engineering charts",
    "description": "Stress-strain curve � a Plotly-style chart (Science and engineering charts) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "line",
        "name": "Line",
        "x": [
          0,
          0.01,
          0.02,
          0.04,
          0.08
        ],
        "y": [
          0,
          100,
          150,
          170,
          190
        ]
      }
    ]
  },
  {
    "id": "s-n-curve",
    "title": "S-N curve",
    "group": "Science and engineering charts",
    "description": "S-N curve � a Plotly-style chart (Science and engineering charts) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "scatter",
        "name": "Scatter",
        "x": [
          1000,
          10000,
          100000,
          1000000
        ],
        "y": [
          300,
          250,
          200,
          170
        ]
      }
    ]
  },
  {
    "id": "ashby-chart",
    "title": "Ashby chart",
    "group": "Science and engineering charts",
    "description": "Ashby chart � a Plotly-style chart (Science and engineering charts) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "scatter",
        "name": "Scatter",
        "x": [
          1,
          2,
          3,
          4,
          5,
          6,
          7,
          8
        ],
        "y": [
          12,
          18,
          15,
          24,
          21,
          30,
          27,
          36
        ]
      }
    ]
  },
  {
    "id": "phase-diagram",
    "title": "Phase diagram",
    "group": "Science and engineering charts",
    "description": "Phase diagram � a Plotly-style chart (Science and engineering charts) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "line",
        "name": "Line",
        "x": [
          0,
          0.3,
          0.5,
          0.7,
          1
        ],
        "y": [
          0,
          0,
          1,
          1,
          0
        ]
      }
    ]
  },
  {
    "id": "arrhenius-plot",
    "title": "Arrhenius plot",
    "group": "Science and engineering charts",
    "description": "Arrhenius plot � a Plotly-style chart (Science and engineering charts) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "regression",
        "name": "Fit",
        "x": [
          1,
          2,
          3,
          4,
          5,
          6,
          7,
          8
        ],
        "y": [
          12,
          18,
          15,
          24,
          21,
          30,
          27,
          36
        ]
      }
    ]
  },
  {
    "id": "piper-diagram",
    "title": "Piper diagram",
    "group": "Science and engineering charts",
    "description": "Piper diagram � a Plotly-style chart (Science and engineering charts) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "ternary",
        "name": "Ternary",
        "matrix": [
          [
            0.2,
            0.4,
            0.6
          ],
          [
            0.3,
            0.7,
            0.5
          ],
          [
            0.1,
            0.5,
            0.8
          ]
        ],
        "labels": [
          "A",
          "B",
          "C"
        ]
      }
    ]
  },
  {
    "id": "ternary-plot",
    "title": "Ternary plot",
    "group": "Science and engineering charts",
    "description": "Ternary plot � a Plotly-style chart (Science and engineering charts) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "ternary",
        "name": "Ternary",
        "matrix": [
          [
            0.6,
            0.3,
            0.1
          ],
          [
            0.2,
            0.5,
            0.3
          ],
          [
            0.3,
            0.2,
            0.5
          ]
        ],
        "labels": [
          "A",
          "B",
          "C"
        ]
      }
    ]
  },
  {
    "id": "wind-rose",
    "title": "Wind rose",
    "group": "Science and engineering charts",
    "description": "Wind rose � a Plotly-style chart (Science and engineering charts) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "barpolar",
        "name": "Rose",
        "labels": [
          "N",
          "E",
          "S",
          "W",
          "NE",
          "SE"
        ],
        "values": [
          4,
          3,
          2,
          5,
          2,
          3
        ]
      }
    ]
  },
  {
    "id": "skew-t",
    "title": "Skew-T log-P diagram",
    "group": "Science and engineering charts",
    "description": "Skew-T log-P diagram � a Plotly-style chart (Science and engineering charts) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "line",
        "name": "Line",
        "x": [
          0,
          2,
          4,
          6
        ],
        "y": [
          1000,
          850,
          700,
          500
        ]
      }
    ]
  },
  {
    "id": "hertzsprung-russell",
    "title": "Hertzsprung-Russell diagram",
    "group": "Science and engineering charts",
    "description": "Hertzsprung-Russell diagram � a Plotly-style chart (Science and engineering charts) drawn by the Python chart engine through the scene contract; synthetic preview fixture.",
    "marks": [
      {
        "type": "scatter",
        "name": "Scatter",
        "x": [
          3000,
          5000,
          6000,
          8000,
          10000
        ],
        "y": [
          10000,
          100,
          1,
          0.1,
          0.01
        ]
      }
    ]
  }
];

export const PLOTLY_CHART_DEFINITIONS: PlotlyChartDefinition[] = RAW.map((recipe) => ({
  figure: recipe.id,
  scenarioId: `plotly/charts/${recipe.id}`,
  title: recipe.title,
  task: 'plotly-recipe',
  group: recipe.group,
  marks: [...new Set(recipe.marks.map((mark) => String(mark.type || 'line')))],
  description: recipe.description,
  panels: [{ title: recipe.title, marks: recipe.marks }] as unknown as MlChartDefinition['panels'],
}));

export const PLOTLY_CHART_GROUPS = Array.from(new Set(PLOTLY_CHART_DEFINITIONS.map((entry) => entry.group)));
export const PLOTLY_CHART_DEFINITION_BY_SCENARIO = new Map(PLOTLY_CHART_DEFINITIONS.map((entry) => [entry.scenarioId, entry]));
