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
