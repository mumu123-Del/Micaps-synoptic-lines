# Micaps-synoptic-lines

**天气系统线客观分析工作台** —— 自动识别并绘制 **槽线 / 切变线 / 辐合线 / 锋线**。

React + Vite + Tailwind CSS 单页工作台，纯前端运行；构建产物是单个 `dist/index.html`（约 260 kB，gzip 约 82 kB），可直接打开或部署到任意静态站点。

> ⚠️ **数据口径**：当前内置的是**合成资料演示场**，用于演示与自检算法流程，**不代表真实天气**。接入 MICAPS 实测格点场的方法见下文。

## 功能

- **四类天气系统线客观识别**：由物理量诊断指数场 + 行进平方（Marching Squares）等值线提取自动绘制，无需人工勾画。
- **折线级结果**：等值线段自动拼接为连续折线（闭合环单独成线），按球面弧长统计线数、总长、均长、沿线指数均值与峰值；短于 120 km 的碎片不计入统计。
- **多层次**：地面、850 hPa、700 hPa、500 hPa 可切换。
- **时间演变**：T+0 ~ T+24 h 逐小时拖动或自动播放，可观察槽线、锋线东移过程。
- **阈值档位与微调**：保守 / 标准 / 灵敏三档预设，四类线各自还有独立开关与阈值滑块（0.40–0.90，手动调整后档位显示为“已微调”）。
- **底图叠加**：高度场 / 温度场等值线（带数值标注、层级自适应）、风羽（5 kt 短羽 / 10 kt 长羽 / 50 kt 旗）、经纬网格；区域 70–140°E / 15–55°N，140×80 格点（0.5° 分辨率）。
- **交互探查**：悬停显示经纬度、高度、温度、涡度、散度；**点击识别线**（画布或图例/统计卡）高亮该线型，并显示被选中折线的排名与长度。
- **导出**：识别线导出 GeoJSON（含线型、排名、长度、闭合标志、阈值与时效等属性），底图导出 PNG。

## 算法

| 线型 | 客观识别指数 | 说明 |
| --- | --- | --- |
| 槽线 | `I = 0.62·norm(∇²H) + 0.38·norm(ζ)` | 高度场拉普拉斯曲率（槽区为正）+ 气旋性涡度 |
| 切变线 | `I = norm(ζ)` | 气旋涡度极大带，ζ = ∂v/∂x − ∂u/∂y |
| 辐合线 | `I = norm(−D)` | 负散度极大带，D = ∂u/∂x + ∂v/∂y |
| 锋线 | `I = 0.55·norm(|∇T|·|def|) + 0.45·norm(|∇T|)` | 锋生函数（温度梯度 × 变形场）+ 温度梯度 |

所有指数归一化到 0–1。流程：

1. 格点场（h / u / v / t / rh）→ 差分求涡度、散度、温度梯度、变形场、锋生函数与高度场曲率；
2. 组成四类指数场 → 对指定阈值用 **Marching Squares** 提取等值线段；
3. `chainSegments` 按共用端点把线段拼成连续折线（O(n)，闭合环识别）；
4. `detectLines` 过滤碎片并按球面弧长统计长度、沿线均值（弧长加权、双线性采样）与峰值。

底图等值线同样走“提取 → 拼接 → 过滤 → 按长度排序"链路，层级间隔由 `niceLevels` 取 1/2/2.5/5×10ⁿ 的整齐值。

## 接入实测资料

把 MICAPS 格点场整理成 `src/lib/meteo.ts` 中 `Fields` 的同名字段即可，指数计算、等值线提取、绘图、统计与导出链路均无需改动：

- 输入：`h`（位势高度 gpm）、`u` / `v`（m/s）、`t`（℃）、`rh`（%）；
- 派生：`vort`、`div`、`tgrad`、`fronto`、`curv` 以及四个指数场；也可直接替换 `generateFields()`，返回同样形状的 `Fields`；
- 网格常量 `LON_MIN/LON_MAX/LAT_MIN/LAT_MAX/NX/NY` 与 `Fields` 的网格保持一致即可（当前 70–140°E / 15–55°N，140×80）。

## 本地运行

```bash
npm install
npm run dev       # 开发服务器
npm run build     # 生产构建 → dist/index.html（单文件）
npm run preview   # 预览构建产物
npx tsc --noEmit  # 类型检查
```

重新生成底图数据（可选，`src/lib/land.ts` 已随仓库提交）：

```bash
node scripts/prepare-land.mjs
```

## 目录结构

```
src/
  App.tsx                 工作台界面与交互（层次、阈值档位、时间轴、图例、导出、统计）
  components/MapView.tsx  Canvas 双画布出图：底图（陆地/等值线/风羽/识别线/标注）与交互层（十字线）
  lib/meteo.ts            客观分析核心算法库（场生成、指数、Marching Squares、折线拼接、检测、等值线层级）
  lib/land.ts             底图陆地多边形（自动生成，见 scripts/prepare-land.mjs）
  index.css               Tailwind 入口
scripts/
  prepare-land.mjs        Natural Earth 陆地数据 → 裁剪 / 抽稀 → src/lib/land.ts
  out/                    本地截图与临时输出（已在 .gitignore 中忽略）
index.html                页面入口
```

## 数据与素材来源

- 海岸线底图：[Natural Earth](https://www.naturalearthdata.com/) 1:110m land（public domain），经 `scripts/prepare-land.mjs` 裁剪到 70–140°E / 15–55°N 并抽稀后内嵌。
- 气象场：项目内合成（槽脊波列 + 东北低压 + 西南低压涡 + 冷/暖锋 tanh 过渡 + 地转风与辐合分量，随时间东移），**非实测资料**。

## 仓库

- 远程：<https://github.com/mumu123-Del/Micaps-synoptic-lines>（私有），主分支 `main`。
- `Micaps-system` 仓库未做任何改动。
- **不要把 GitHub PAT 等凭据写入代码、脚本、README 或提交历史**；推送使用临时凭据，用完请到 GitHub Settings 撤销。

```bash
git push -u origin main
```

如需避免令牌出现在命令行历史中，可用 `GIT_ASKPASS` 读取环境变量：

```bash
GIT_ASKPASS=/path/to/askpass.sh git push -u origin main
```
