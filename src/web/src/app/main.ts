import { createApp } from 'vue';
import { createPinia } from 'pinia';
import App from './App.vue';
import '../shared/styles/tokens.css';
import '../shared/styles/base.css';
import '../shared/styles/primitives.css';
import '../shared/styles/controls.css';
import '../shared/styles/widgets.css';
import '../shared/styles/timeline-canvas.css';
import { installPalette } from '../shared/styles/palette';
import { purgeStaleLocalCaches } from '../shared/platform/local-cache-cleanup';

purgeStaleLocalCaches();
installPalette();
createApp(App).use(createPinia()).mount('#app');
