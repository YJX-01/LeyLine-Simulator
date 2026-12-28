/**
 * Tree-shaken base ECharts core bundle for standard charts.
 *
 * Registers only common series (Bar, Line, Pie, Scatter), essential components,
 * `UniversalTransition`, and `CanvasRenderer`. Re-exports `init` and `use` so
 * `echarts-advanced.ts` attaches optional series to the same registry without
 * duplicating `echarts/core`. Loaded dynamically via `echarts-engine.ts` to keep
 * charts outside `WorkspaceShell`'s static closure (`check-build.mjs` budget gate).
 */
import { init, use } from 'echarts/core';
import {
  BarChart,
  LineChart,
  PieChart,
  ScatterChart,
} from 'echarts/charts';
import {
  GraphicComponent,
  GridComponent,
  LegendComponent,
  MarkLineComponent,
  MarkPointComponent,
  TooltipComponent,
} from 'echarts/components';
import { UniversalTransition } from 'echarts/features';
import { CanvasRenderer } from 'echarts/renderers';

use([
  PieChart,
  BarChart,
  LineChart,
  ScatterChart,
  TooltipComponent,
  LegendComponent,
  GridComponent,
  MarkPointComponent,
  MarkLineComponent,
  GraphicComponent,
  UniversalTransition,
  CanvasRenderer,
]);

export { init, use };
