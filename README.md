# Micaps-synoptic-lines

**天气系统线客观分析工作台** —— 自动识别并绘制 **槽线 / 切变线 / 辐合线 / 锋线**。

基于 React + Vite + Tailwind CSS 的单页工作台，纯前端运行，构建产物为单个 `dist/index.html`，可直接双击打开或部署到任意静态站点。

## 功能

- **四类天气系统线客观识别**：由物理量诊断指数场 + 行进平方（Marching Squares）等值线提取自动绘制，无需人工勾画。
- **多层次**：地面、850 hPa、700 hPa、500 hPa 可切换。
- **时间演变**：T+0 ~ T+24 h 逐小时拖动或自动播放，可观察槽线、锋线东移过程。
- **可调阈值**：四类线独立开关与阈值滑块，阈值越低线越密。
- **底图叠加**：高度场 / 温度场等值线、风羽（u/v）、经纬网格；中国区域 70–140°E / 15–55°N，140×80 格点（0.5° 分辨率）。
- **格点探查**：鼠标悬停实时显示经纬度、高度、温度、涡度、散度。
- **结果统计**：线段数、总长度（km）、平均强度、峰值。
- **导出**：识别线导出 GeoJSON，底图导出 PNG。

## 算法

| 线型 | 客观识别指数 | 说明 |
| --- | --- | --- |
| 槽线 | `0.62·norm(∇²H) + 0.38·norm(ζ)` | 高度场拉普拉斯曲率（槽区为正）+ 气旋性涡度 |
| 切变线 | `norm(ζ)` | 气旋涡度极大带，ζ = ∂v/∂x − ∂u/∂y |
| 辐合线 | `norm(−D)` | 负散度极大带，D = ∂u/∂x + ∂v/∂y |
| 锋线 | `0.55·norm(|∇T|·|def|) + 0.45·norm(|∇T|)` | 锋生函数（温度梯度 × 变形场）+ 温度梯度 |

工作流程：合成/接入格点场 → 差分求涡度、散度、温度梯度、锋生函数与曲率 → 归一化为 0~1 的识别指数场 → 对指定阈值用 Marching Squares 提取等值线 → 球面近似积分给出线段长度，并统计平均强度与峰值。

当前内置**合成气象场**：槽脊波列 + 东北低压 + 西南低压涡 + 冷/暖锋 tanh 过渡 + 地转风与辐合分量，四类系统随时间东移，便于演示与算法自检。接入实测资料时，只需把 MICAPS 格点场整理成 `src/lib/meteo.ts` 中 `Fields` 的同名字段（`h/u/v/t/rh` 及其派生的 `vort/div/tgrad/fronto/curv`），指数计算与提取链路无需改动。

## 本地运行

```bash
npm install
npm run dev       # 开发服务器
npm run build     # 生产构建 → dist/index.html（单文件）
npm run preview   # 预览构建产物
```

## 目录结构

```
src/
  App.tsx                 工作台界面与交互（层次、时间轴、阈值、导出、统计）
  components/MapView.tsx  Canvas 出图：底图、等值线、风羽、识别线及标记
  lib/meteo.ts            客观分析核心算法库（场生成、指数、Marching Squares、轮廓）
  index.css               Tailwind 入口
index.html                页面入口
```

## 仓库

- 远程仓库：`https://github.com/mumu123-Del/Micaps-synoptic-lines.git`，主分支 `main`
- `Micaps-system` 仓库未做任何改动。
- **不要**把 GitHub PAT 等凭据写入代码、脚本或提交历史；推送使用临时凭据（见下），用完即到 GitHub 设置中撤销。

```bash
git push -u origin main
```

推送时可用 `GIT_ASKPASS` 从环境变量读取临时令牌，避免出现在命令行历史里：

```bash
GIT_ASKPASS=/path/to/askpass.sh git push -u origin main
```
