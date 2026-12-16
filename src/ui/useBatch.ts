import { computed, onBeforeUnmount, ref } from 'vue';

/**
 * 现代化多选 / 批量编辑状态管理（全选 / 反选 / 连选 / 长按进入）。
 * 四个列表页（角色 / 音色 / 音频库 / 音效库）共用同一套交互手感。
 */
export function useBatch(getIds: () => string[]) {
  const active = ref(false);
  const selected = ref<Set<string>>(new Set());
  /** 连选模式（手机无 Shift 键时也能一点起点、一点终点批量连选整段） */
  const rangeMode = ref(false);
  const anchorId = ref('');

  let pressTimer: ReturnType<typeof setTimeout> | null = null;
  let pressX = 0;
  let pressY = 0;
  let suppressUntil = 0;

  const ids = computed(() => getIds());
  const idSet = computed(() => new Set(ids.value));
  const total = computed(() => ids.value.length);
  const count = computed(() => {
    const valid = idSet.value;
    let n = 0;
    for (const id of selected.value) if (valid.has(id)) n += 1;
    return n;
  });
  const allSelected = computed(() => total.value > 0 && count.value === total.value);

  function selectedList(): string[] {
    const valid = idSet.value;
    return [...selected.value].filter((id) => valid.has(id));
  }

  function isSelected(id: string): boolean {
    return selected.value.has(id);
  }

  function enter(firstId?: string): void {
    active.value = true;
    rangeMode.value = false;
    const next = new Set<string>();
    if (firstId) {
      next.add(firstId);
      anchorId.value = firstId;
    } else {
      anchorId.value = '';
    }
    selected.value = next;
  }

  function exit(): void {
    active.value = false;
    rangeMode.value = false;
    anchorId.value = '';
    selected.value = new Set();
  }

  function toggle(id: string, event?: MouseEvent | KeyboardEvent): void {
    const list = ids.value;
    const useRange = (event && 'shiftKey' in event && event.shiftKey) || rangeMode.value;
    if (useRange && anchorId.value && anchorId.value !== id) {
      const from = list.indexOf(anchorId.value);
      const to = list.indexOf(id);
      if (from >= 0 && to >= 0) {
        const [start, end] = from < to ? [from, to] : [to, from];
        const next = new Set(selected.value);
        for (let i = start; i <= end; i += 1) next.add(list[i]);
        selected.value = next;
        anchorId.value = id;
        return;
      }
    }
    const next = new Set(selected.value);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    selected.value = next;
    anchorId.value = id;
  }

  function selectAll(): void {
    if (allSelected.value) {
      selected.value = new Set();
      anchorId.value = '';
      return;
    }
    selected.value = new Set(ids.value);
    anchorId.value = ids.value[ids.value.length - 1] || '';
  }

  function invert(): void {
    const next = new Set<string>();
    for (const id of ids.value) {
      if (!selected.value.has(id)) next.add(id);
    }
    selected.value = next;
    anchorId.value = '';
  }

  function toggleRange(): void {
    rangeMode.value = !rangeMode.value;
  }

  function clearPress(): void {
    if (pressTimer) {
      clearTimeout(pressTimer);
      pressTimer = null;
    }
  }

  /** 长按任意行（兼容手机触摸与桌面鼠标）直接进入多选模式并选中该行 */
  function startPress(id: string, event: TouchEvent | MouseEvent): void {
    if (active.value) return;
    if ('button' in event && event.button !== 0) return;
    const pt = 'touches' in event ? event.touches[0] : event;
    if (!pt) return;
    pressX = pt.clientX;
    pressY = pt.clientY;
    clearPress();
    pressTimer = setTimeout(() => {
      pressTimer = null;
      suppressUntil = Date.now() + 450;
      enter(id);
      try {
        navigator.vibrate?.(12);
      } catch {
        /* ignore */
      }
    }, 420);
  }

  function movePress(event: TouchEvent | MouseEvent): void {
    if (!pressTimer) return;
    const pt = 'touches' in event ? event.touches[0] : event;
    if (!pt) return;
    if (Math.hypot(pt.clientX - pressX, pt.clientY - pressY) > 10) clearPress();
  }

  function endPress(): void {
    clearPress();
  }

  /** 刚长按松手时的那次 click 要吞掉，避免误触发行点击或取消选中 */
  function shouldSuppressClick(): boolean {
    return Date.now() < suppressUntil;
  }

  onBeforeUnmount(clearPress);

  return {
    active,
    selected,
    rangeMode,
    anchorId,
    count,
    total,
    allSelected,
    selectedList,
    isSelected,
    enter,
    exit,
    toggle,
    selectAll,
    invert,
    toggleRange,
    startPress,
    movePress,
    endPress,
    shouldSuppressClick,
  };
}
