<script setup lang="ts">
import WorkbenchDialog from '../ui/WorkbenchDialog.vue';

defineEmits<{ close: [] }>();

const groups = [
  {
    title: '图层过滤（开关切换）',
    items: [
      { label: '动作层 / 伤害层', keys: 'F1 / F2' },
      { label: '增益层 / 充能层', keys: 'F3 / F4' },
      { label: '附着层 / 怪物层', keys: 'F5 / F6' },
      { label: '状态层', keys: 'F7' },
    ],
  },
  {
    title: '队员与常用录入',
    items: [
      { label: '循环切换动作 / 伤害 / 增益输入', keys: '`' },
      { label: '上下文智能切人', keys: '1 ~ 4' },
      { label: '常用伤害 / 常用增益（前 6 项）', keys: '5 ~ 9 / 0' },
      { label: '播放 / 暂停播放头', keys: 'Space' },
      { label: '步进光标（Shift 为 1 秒）', keys: '← / →' },
      { label: '跳至起点 / 轴尾', keys: 'Home / End' },
      { label: '围绕播放头缩放', keys: 'Ctrl+滚轮 / + -' },
    ],
  },
  {
    title: '动作直录（动作层）',
    items: [
      { label: '普攻（自动递进 A1/A2…）', keys: 'A' },
      { label: '重击 / 战技 / 爆发', keys: 'Z / E / Q' },
      { label: '特殊E / 特殊Q', keys: 'Shift+E / Shift+Q' },
      { label: '切人 / 下落攻击', keys: 'C / P' },
      { label: '闪避 / 跳跃', keys: 'D / J' },
    ],
  },
  {
    title: '剪辑与选区',
    items: [
      { label: '临时关闭磁吸精确到 1ms', keys: 'Alt + 拖拽' },
      { label: '多选 / 范围选', keys: 'Ctrl / Shift + 点击' },
      { label: '复制 / 剪切 / 粘贴至播放头', keys: 'Ctrl+C / X / V' },
      { label: '紧接选区末尾克隆', keys: 'Ctrl+D' },
      { label: '删除选中记录', keys: 'Delete / Backspace' },
      { label: '撤销 / 重做', keys: 'Ctrl+Z / Y' },
      { label: '取消选区或关闭弹窗', keys: 'Escape' },
    ],
  },
] as const;
</script>

<template>
  <WorkbenchDialog title="快捷键速查" @close="$emit('close')">
    <div class="shortcut-grid">
      <section v-for="group in groups" :key="group.title" class="shortcut-card">
        <h3>{{ group.title }}</h3>
        <ul>
          <li v-for="item in group.items" :key="item.label">
            <span>{{ item.label }}</span>
            <kbd data-ui-badge="normal">{{ item.keys }}</kbd>
          </li>
        </ul>
      </section>
    </div>
  </WorkbenchDialog>
</template>

<style scoped>
.shortcut-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}

.shortcut-card {
  padding: 14px;
  border: 1px solid var(--line);
  border-radius: 8px;
  background: var(--surface-raised);
  display: grid;
  gap: 8px;
  align-content: start;
}

.shortcut-card h3 {
  font-size: var(--font-control);
  color: var(--element-hydro-deep);
}

.shortcut-card ul {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  gap: 6px;
}

.shortcut-card li {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}

.shortcut-card kbd {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 22px;
  padding: 0 6px;
  border: 1px solid var(--line);
  border-radius: 4px;
  background: var(--surface-subtle);
  color: var(--ink);
  font-family: var(--font-ui);
  font-size: var(--font-badge);
  font-weight: 700;
  white-space: nowrap;
}

@media (max-width: 680px) {
  .shortcut-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
