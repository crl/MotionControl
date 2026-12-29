# MotionControl · 水滴开关

[在浏览器里试一试](https://crl.github.io/MotionControl/)

把水滴拖向右边，苔藓沿途返绿，花朵依次开放。往左拖，花朵垂下，苔藓恢复枯黄。拖到一半可以停住或往回拉。

<p>
  <a href="https://crl.github.io/MotionControl/"><img src="assets/preview.webp" width="48%" alt="关闭时，水滴落在枯草上"></a>
  <a href="https://crl.github.io/MotionControl/"><img src="assets/bloom.webp" width="48%" alt="开启时，水滴折射出盛开的雏菊"></a>
</p>

## 操作

- 鼠标点击、按住拖动，或用手指左右滑动。慢拖松手时吸附到最近一侧，快滑时考虑手势方向。
- 按 Tab 聚焦，空格或回车切换，左右方向键指定状态，Esc 取消拖动。
- 在演示页按 M 切换静音。系统开启减少动态效果时，点击直接切换状态。

## 本地运行

使用 Node.js 18 或更新版本，无需安装依赖。

```sh
npm run dev
```

浏览器打开 [http://127.0.0.1:4173/](http://127.0.0.1:4173/)。如端口已占用，可执行 `npm run dev -- --port 4174`。

| 命令 | 用途 |
| --- | --- |
| `npm test` | 校验图集索引、拖动轨迹、音效和离线打包 |
| `npm run build` | 生成自带全部资源的 `dist/dew-switch.js`，此后可以直接打开根目录的 `index.html` |
| `npm run build -- --html` | 额外生成可单独复制的离线文件 `dist/index.html` |

## 在自己的页面中使用

执行构建后，复制 `dist/dew-switch.js` 到目标页面旁边。

```html
<dew-switch id="garden" name="garden" aria-label="小花园" style="width: 320px"></dew-switch>
<script src="./dew-switch.js"></script>
<script>
  const garden = document.getElementById('garden')
  garden.addEventListener('change', () => {
    document.body.classList.toggle('spring', garden.checked)
  })
</script>
```

支持 `checked`、`disabled`、`muted`、`name` 和 `value` 属性。使用 `garden.checked = true` 或 `garden.toggle()` 可以控制状态。用户操作会依次触发 `input` 和 `change` 事件。等待 `garden.ready` 后可使用完整动效。

## 实现与素材

`src/dew-switch.js` 包含指针与键盘交互、轨迹插值、声音调度和渲染。WebGL 2 按水滴形变对齐相邻采样，无法使用时切换为 Canvas 2D。演示页的环境光随开关状态变化。

图集和环境音改编自「高亮一下 sorghum」的水滴开关演示。保留了两个滑动方向的差异，去除了录屏指针，并单独调整水滴的透光和边缘高光。原素材权利归原作者所有。
