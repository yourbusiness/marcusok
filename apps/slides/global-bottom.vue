<script setup lang="ts">
// 恒定极光层（Global Bottom 槽位）：不属于任何 slide，转场零参与。
// 背景交互：按当前页码派生种子重新生成有机多边形——每翻一页，
// 极光形状平滑变形到新形状（clip-path 数值恒定点数，可插值过渡）。
// 参考稿同款思路（glowSeed 按页变化）；配色保持品牌 indigo/violet/cyan。
import { computed } from "vue";
import { useNav } from "@slidev/client";

const nav = useNav();

/** 种子随机（mulberry32）：同页形状稳定，翻页形状全新 */
function mulberry32(seed: number) {
  return function () {
    let t = (seed += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 固定 8 顶点的有机团状光斑：随机中心（20%–80%）+ 有界半径（18%–44%），
    保证任何种子下都是"深色底主导 + 局部光斑"，不会出现铺满整页的紫海。
    点数恒定是 clip-path 平滑插值的前提。 */
function blobPoints(rand: () => number): string {
  const cx = 20 + rand() * 60;
  const cy = 20 + rand() * 60;
  const pts: string[] = [];
  for (let i = 0; i < 8; i++) {
    const angle = (i / 8) * Math.PI * 2 + (rand() - 0.5) * 1.1;
    const r = 18 + rand() * 26;
    const x = cx + Math.cos(angle) * r;
    const y = cy + Math.sin(angle) * r;
    pts.push(`${x.toFixed(1)}% ${y.toFixed(1)}%`);
  }
  return `polygon(${pts.join(", ")})`;
}

/** computed 派生（而非 watch）：直接以 #/N 加载与 SPA 导航都能覆盖；
    三个 blob 共享同一随机流（同页形状协调） */
function blob(no: number): string {
  return blobPoints(mulberry32(205 + (no || 1) * 131));
}

const blobA = computed(() => blob(nav.currentSlideNo.value));
const blobB = computed(() => blob(nav.currentSlideNo.value + 17));
const blobC = computed(() => blob(nav.currentSlideNo.value + 53));
</script>

<template>
  <div
    class="aurora-bg transform-gpu overflow-hidden pointer-events-none"
    aria-hidden="true"
  >
    <div class="blob blob-a" :style="{ clipPath: blobA }"></div>
    <div class="blob blob-b" :style="{ clipPath: blobB }"></div>
    <div class="blob blob-c" :style="{ clipPath: blobC }"></div>
  </div>
</template>

<style>
.aurora-bg {
  position: absolute;
  inset: 0;
  filter: blur(70px) hue-rotate(0deg);
}

.blob {
  position: absolute;
  inset: 0;
  /* 形状随页码变形：clip-path 插值过渡 */
  transition: clip-path 1.1s cubic-bezier(0.22, 1, 0.36, 1);
}

.blob-a {
  background: linear-gradient(to right, #4338ca, #7c3aed);
  opacity: 0.35;
}

.blob-b {
  background: linear-gradient(to left, #a855f7, #6366f1);
  opacity: 0.35;
}

.blob-c {
  background: linear-gradient(to top, #67e8f9, #a5b4fc);
  opacity: 0.18;
}
</style>
