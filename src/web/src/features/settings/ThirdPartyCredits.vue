<script setup lang="ts">
import { onMounted, ref } from 'vue';
import UiCloseButton from '../../shared/ui/UiCloseButton.vue';
import UiButton from '../../shared/ui/UiButton.vue';
import UiCard from '../../shared/ui/UiCard.vue';
import UiTable from '../../shared/ui/UiTable.vue';
import { useErrorToast } from '../../shared/overlays/use-error-toast';

type Dependency = {
  id: string;
  license: string;
  productionDependencyClosure: boolean;
  desktopRuntime: boolean;
  direct: Array<{ importer: string; group: string }>;
  modified: string[];
  noticeStatus: string;
};

type Source = {
  id: string;
  name: string;
  url: string | null;
  license: string;
  usage: string;
  licenseFile?: string;
};

const packages = ref<Dependency[]>([]);
const sources = ref<Source[]>([]);
const directCount = ref(0);
const showAll = ref(false);
const bundled = ref<Array<{ name: string; version: string; license: string }>>([]);

function usage(pkg: Dependency) {
  if (pkg.desktopRuntime) return '桌面运行时';
  if (pkg.direct.length && pkg.direct.every(item => item.group === 'devDependencies')) return '构建与测试';
  return pkg.productionDependencyClosure ? '生产依赖闭包' : '构建与测试';
}

const error = ref('');
useErrorToast(error, {
  onDismiss: () => {
    error.value = '';
  },
});

const documentText = ref('');
const documentTitle = ref('');
const loading = ref(false);
const base = `${import.meta.env.BASE_URL}licenses/`;

async function load(path: string) {
  const response = await fetch(base + path);
  if (!response.ok) throw new Error('许可资料加载失败，请重试。');
  return response;
}

async function showDocument(path: string, title: string) {
  loading.value = true;
  error.value = '';
  try {
    documentText.value = await (await load(path)).text();
    documentTitle.value = title;
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '许可资料加载失败。';
  } finally {
    loading.value = false;
  }
}

function sourceLicensePath(source: Source): string | undefined {
  return source.licenseFile?.replace(/^licenses\//, '');
}

onMounted(async () => {
  try {
    const [dependencies, credits] = await Promise.all([
      load('dependencies.json').then(response => response.json()),
      load('sources.json').then(response => response.json()),
    ]);
    if (import.meta.env.PROD) {
      bundled.value = (await (await load('bundled-packages.json')).json()).packages;
    }
    packages.value = dependencies.packages;
    directCount.value = dependencies.summary.directPackages;
    sources.value = credits.sources;
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '许可资料加载失败。';
  }
});
</script>

<template>
  <section class="third-party-credits ui-stack" data-gap="xl">
    <p v-if="packages.length">
      {{ directCount }} 个直接依赖 · {{ packages.length }} 个包版本 · {{ sources.length }} 项代码、素材与资料来源
    </p>
    <p v-else>正在加载许可资料…</p>
    <div class="ui-cluster" data-gap="md">
      <UiButton variant="soft" tone="primary" :disabled="loading" @click="showDocument('LICENSE', '项目许可证（MITNC-1.0）')">
        项目协议（MITNC-1.0）
      </UiButton>
      <UiButton variant="soft" tone="primary" :disabled="loading" @click="showDocument('NOTICE.md', '许可与鸣谢说明')">
        许可与鸣谢说明
      </UiButton>
      <UiButton variant="soft" tone="primary" :disabled="loading" @click="showDocument('npm-licenses.txt', '依赖许可原文')">
        依赖许可原文
      </UiButton>
      <UiButton variant="soft" tone="primary" :disabled="loading" @click="showDocument('upstream/pillow.txt', '素材处理工具许可（Pillow）')">
        素材处理工具许可
      </UiButton>
    </div>
    <UiCard v-if="documentTitle" class="license-reader" padding="md">
      <div class="ui-split" data-gap="lg">
        <h3>{{ documentTitle }}</h3>
        <UiCloseButton label="关闭原文" @click="documentTitle = ''; documentText = ''" />
      </div>
      <pre tabindex="0">{{ documentText }}</pre>
    </UiCard>
    <details v-if="bundled.length">
      <summary>本次网页代码 · {{ bundled.length }} 个第三方包</summary>
      <p v-for="pkg in bundled" :key="pkg.name">{{ pkg.name }}@{{ pkg.version }} · {{ pkg.license }}</p>
    </details>
    <h3>软件依赖</h3>
    <UiButton variant="soft" tone="primary" @click="showAll = !showAll">
      {{ showAll ? '只看直接依赖' : '查看全部间接依赖' }}
    </UiButton>
    <UiTable sticky-header class="credit-table" label="软件依赖">
      <thead>
        <tr>
          <th>包与版本</th>
          <th>协议</th>
          <th>用途</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="pkg in packages.filter(item => showAll || item.direct.length)" :key="pkg.id">
          <td>
            {{ pkg.id }}
            <small v-if="pkg.modified.length">本地存储兼容补丁</small>
            <small v-if="pkg.noticeStatus === 'declaration-only'">安装包仅附协议声明</small>
          </td>
          <td>{{ pkg.license }}</td>
          <td>{{ usage(pkg) }}</td>
        </tr>
      </tbody>
    </UiTable>
    <h3>代码、素材与资料</h3>
    <article v-for="source in sources" :key="source.id" class="ui-stack" data-gap="sm">
      <h4>{{ source.name }}</h4>
      <p>{{ source.usage }}</p>
      <small>{{ source.license }}</small>
      <code v-if="source.url">{{ source.url }}</code>
      <UiButton
        v-if="sourceLicensePath(source)"
        variant="soft"
        tone="primary"
        @click="showDocument(sourceLicensePath(source)!, source.name + ' · 许可原文')"
      >
        查看许可原文
      </UiButton>
    </article>
    <p class="native-notices">桌面组件声明位于应用目录的 LICENSE 和 LICENSES.chromium.html。</p>
  </section>
</template>
