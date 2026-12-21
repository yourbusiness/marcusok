<script setup lang="ts">
// 恒定极光层：渲染在应用级 Global Bottom 槽位（不属于任何 slide），
// 转场时完全不参与——这是参考稿（KubeCon 深色稿）"转场不生硬"的架构关键。
// 构成：黑容器底 + 3 个出血多边形渐变 blob + blur(70px) 熔成有机极光。
// blob 坐标刻意越界（>100% / <0%）制造出血；透明度分层 0.4 / 0.4 / 0.2。
</script>

<template>
  <div
    class="aurora-bg transform-gpu overflow-hidden pointer-events-none"
    aria-hidden="true"
  >
    <div class="blob blob-a"></div>
    <div class="blob blob-b"></div>
    <div class="blob blob-c"></div>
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
}

.blob-a {
  background: linear-gradient(to right, #4338ca, #7c3aed);
  clip-path: polygon(
    106.5% 71.2%,
    60.3% 97.3%,
    51.5% 106.4%,
    32.9% 72.7%,
    117.9% 68.9%,
    125.4% 94.8%,
    120.4% 106.8%,
    -27.5% -0.3%,
    97.6% 40.4%,
    -12.1% 102.6%
  );
  opacity: 0.4;
}

.blob-b {
  background: linear-gradient(to left, #a855f7, #6366f1);
  clip-path: polygon(
    106.5% 71.2%,
    60.3% 97.3%,
    51.5% 106.4%,
    32.9% 72.7%,
    117.9% 68.9%,
    125.4% 94.8%,
    120.4% 106.8%
  );
  opacity: 0.4;
}

.blob-c {
  background: linear-gradient(to top, #67e8f9, #a5b4fc);
  clip-path: polygon(106.5% 71.2%, 60.3% 97.3%, 51.5% 106.4%, 32.9% 72.7%);
  opacity: 0.2;
}
</style>
