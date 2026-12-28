import { nextTick, ref } from "vue";

/** The state of a tablist with *count* tabs: roving tabindex, and arrow keys while a tab has focus (WAI-ARIA tabs). */
export function useTabs(count) {
  const current = ref(0);
  const tabs = ref([]);
  const go = (n) => {
    current.value = (n + count) % count;
  };
  const onKey = async (e) => {
    const moves = {
      ArrowLeft: current.value - 1,
      ArrowRight: current.value + 1,
      Home: 0,
      End: count - 1,
    };
    if (!(e.key in moves)) return;
    e.preventDefault();
    go(moves[e.key]);
    await nextTick();
    tabs.value[current.value]?.focus();
  };
  return { current, tabs, go, onKey };
}
