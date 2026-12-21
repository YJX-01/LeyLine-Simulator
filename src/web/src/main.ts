import { createApp } from 'vue';
import { createPinia } from 'pinia';
import App from './App.vue';
import './styles/base.css';
import './styles/design-language.css';
import './styles/scrollbar.css';
import './styles/picker.css';
import './styles/import-flow.css';
import './styles/artifact-cards.css';
import './styles/action-cards.css';
/* Keep light workspace layout overrides after fantasy and sidebar base styles. */
import './styles/workspace-fantasy.css';
import './styles/sidebar.css';
import './styles/workspace-layout.css';
import { installPalette } from './styles/palette';
import { purgeStaleLocalCaches } from './platform/local-cache-cleanup';
purgeStaleLocalCaches();
installPalette();
createApp(App).use(createPinia()).mount('#app');
