import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, disposePinia, setActivePinia } from 'pinia';
import { effectScope, nextTick, ref } from 'vue';
import { useToastStore } from '../../../../src/web/src/stores/workspace/toast';
import { useErrorToast } from '../../../../src/web/src/composables/ui/use-error-toast';

let pinia: ReturnType<typeof createPinia>;

beforeEach(() => {
  vi.useFakeTimers();
  pinia = createPinia();
  setActivePinia(pinia);
});

afterEach(() => {
  disposePinia(pinia);
  vi.useRealTimers();
});

describe('toast store and useErrorToast', () => {
  it('auto-dismisses after duration and pauses/resumes on hover', () => {
    const store = useToastStore();
    store.show('本地保存失败', { durationMs: 3000 });
    expect(store.items).toHaveLength(1);
    expect(store.items[0].message).toBe('本地保存失败');

    vi.advanceTimersByTime(1500);
    store.pause();
    vi.advanceTimersByTime(5000);
    expect(store.items).toHaveLength(1);

    store.resume();
    vi.advanceTimersByTime(1499);
    expect(store.items).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(store.items).toHaveLength(0);
  });

  it('deduplicates shared store errors across page switches after dismissal', async () => {
    const store = useToastStore();
    const sharedError = ref('本地账号草稿无法读取，未覆盖原始草稿。');

    const scopeA = effectScope();
    scopeA.run(() => {
      useErrorToast(sharedError, { key: 'account-store-error' });
    });
    expect(store.items).toHaveLength(1);

    store.dismiss(store.items[0].id, 'user');
    expect(store.items).toHaveLength(0);
    scopeA.stop();

    const scopeB = effectScope();
    scopeB.run(() => {
      useErrorToast(sharedError, { key: 'account-store-error' });
    });
    expect(store.items).toHaveLength(0);

    sharedError.value = '';
    await nextTick();
    sharedError.value = '本地账号草稿无法读取，未覆盖原始草稿。';
    await nextTick();
    expect(store.items).toHaveLength(1);
    scopeB.stop();
  });

  it('dismisses local toast when reactive error clears and invokes onDismiss on close', async () => {
    const store = useToastStore();
    const localError = ref('');

    const scope = effectScope();
    scope.run(() => {
      useErrorToast(localError, { onDismiss: () => { localError.value = ''; } });
    });

    localError.value = '队伍已经有这位角色';
    await nextTick();
    expect(store.items).toHaveLength(1);

    store.dismiss(store.items[0].id, 'user');
    expect(store.items).toHaveLength(0);
    expect(localError.value).toBe('');

    localError.value = '队伍已经有这位角色';
    await nextTick();
    expect(store.items).toHaveLength(1);

    localError.value = '';
    await nextTick();
    expect(store.items).toHaveLength(0);
    scope.stop();
  });
});
