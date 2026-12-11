import { ref } from 'vue';
import { getSettings, onSettingsChange, type Settings } from '@/core/settings';

/**
 * 设置的单例（响应式镜像）。
 *
 * core/settings.ts 故意不依赖 Vue（这样第三方也能直接用），所以这里做一层桥：
 * 任何地方 updateSettings() 之后，这个 ref 会换成本新的对象，界面自动重绘。
 */

const current = ref<Settings>(getSettings());

onSettingsChange((next) => {
  current.value = next;
});

export function useSettings() {
  return current;
}

/** 让镜像和磁盘对齐（打开面板时调一次，防止别的标签页改过）。 */
export function refreshSettings(): void {
  current.value = getSettings();
}
