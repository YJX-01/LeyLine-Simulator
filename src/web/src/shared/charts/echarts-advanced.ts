/**
 * Secondary ECharts registration chunk for specialized visualization types.
 *
 * Registers Chord, Sunburst, Treemap, Heatmap, Sankey, and VisualMap onto the shared
 * `echarts-bundle` core registry via `use()`. Kept separate from the base bundle so
 * initial chart renders only download these modules when an option actually needs them.
 */
import {
  ChordChart,
  HeatmapChart,
  SankeyChart,
  SunburstChart,
  TreemapChart,
} from 'echarts/charts';
import { VisualMapComponent } from 'echarts/components';
import { use } from './echarts-bundle';

use([
  ChordChart,
  SunburstChart,
  TreemapChart,
  HeatmapChart,
  SankeyChart,
  VisualMapComponent,
]);
