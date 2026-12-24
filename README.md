# 天气系统线客观分析

根据物理特征和规则，从格点资料自动识别并绘制**槽线、切变线、辐合线、锋线**（冷锋、暖锋、准静止锋、锢囚锋），另可识别脊线和急流轴。为 [Micaps-system](https://github.com/mumu123-Del/Micaps-system) 编写，也可单独运行。

![2024年7月1日08时综合图：梅雨锋自长江中下游伸向日本](docs/images/composite.jpg)

- 每条线都列出判据的实测值和参考值，可以核对为什么画在这里。
- 锋线、槽线和切变线给出与预报员画法吻合的概率，由中央气象台、日本气象厅和美国 WPC 的人工分析率定。
- 算法是零依赖的 TypeScript 纯函数，浏览器、Node 和接口共用一份代码。
- 资料来自 GFS 0.5°（2021 年至今，自动下载），也可打开 MICAPS 第 4、11 类文件。
- 结果可拖动、改类型、删除，存入 PostgreSQL，导出为 MICAPS 第 14 类、GeoJSON 或 PNG。

算法、检验结果和局限见 [docs/ALGORITHM.md](docs/ALGORITHM.md)。**使用前请先看“已知局限”**：以中央气象台的人工分析为准，700、850 hPa 的槽线和切变线能找到一半左右，地面锋线能找到 44%，画出的线也有相当一部分对不上。结果是初稿，需要预报员核对。

## 发布到另一个仓库

```bash
bash scripts/publish.sh https://github.com/<账号>/<新仓库>.git main
```

目标仓库须先建好，凭据由 git 提示输入。

## 运行

需要 Node.js 22 以上和 PostgreSQL 16，并能访问 `noaa-gfs-bdp-pds.s3.amazonaws.com`（备用 `nomads.ncep.noaa.gov`，仅近 10 天）。

```bash
npm ci
cp .env.example .env          # 填写数据库连接
npx drizzle-kit push --dialect postgresql --schema ./src/db/schema.ts --url "postgresql://用户:密码@127.0.0.1:5432/数据库"
npm run build
npm start                     # http://localhost:3000
```

没有登录和权限控制，只适合本机或内网使用。

## 装进 Micaps-system

Micaps-system 的“客观分析锋面与槽线”图层在实时模式下原本没有内容。下面的命令会补上它：

```bash
node integration/install.mjs ../Micaps-system
cd ../Micaps-system
npm run build && npm start -- -H 127.0.0.1
```

脚本改 3 个文件（共 15 行），新增一个接口 `/api/live/lines` 和一个取数 hook，并复制算法源码。它不会提交或推送，改动可用 `git diff` 查看。已经装过旧版的，重新运行同一条命令即可更新。补丁在提交 `0710193` 和 `a1918d2` 上验证过。

如果 `npm run build` 报 `navier-stokes/…` 找不到 `three` 或 `katex`：这是 Micaps-system 主分支自 `a1918d2` 起的问题，与补丁无关。该目录有自己的 `package.json`，把它加进根目录 `tsconfig.json` 的 `exclude` 即可：

```json
"exclude": ["node_modules", "navier-stokes"]
```

![Micaps-system 实时地面图上叠加的锋线](docs/images/micaps-system.jpg)

说明：

- Micaps-system 自带的实时网格是 4°×6°，分辨不出锋区，所以接口另取 GFS 0.5° 分析，只在主窗选择 GFS 时绘制。GFS 每 3 小时一个时次，取与当前图最近的，相差不超过 1 小时。
- 请用生产构建查看。`npm run dev` 下原仓库的分析画布是空白的，与此补丁无关。
- Micaps-system 没有辐合线类型，以切变线加“辐合线”标签表示。

## 接口

```bash
# 最近时次，东亚，全部层次
curl "http://localhost:3000/api/lines"

# 指定时次和层次，输出 Micaps-system 的标注格式
curl "http://localhost:3000/api/lines?cycle=2024070100&level=850&format=annotations"

# 直接出图
curl "http://localhost:3000/api/lines?cycle=2024070100&level=surface&format=svg" -o chart.svg
```

| 参数 | 取值 |
| --- | --- |
| `cycle` | 起报时间 `YYYYMMDDHH`（世界时），缺省为最近完整时次 |
| `hour` | 预报时效，0–240，间隔 3 |
| `region` | `east-asia`、`north-america`、`europe` |
| `level` | `500`、`700`、`850`、`925`、`surface`，逗号分隔 |
| `kinds` | `trough`、`ridge`、`shear-line`、`convergence-line`、`cold-front`、`warm-front`、`stationary-front`、`occluded-front`、`jet` |
| `minConfidence` | 可信度下限，默认 0（线已经过取舍） |
| `format` | `json`、`annotations`、`geojson`、`diamond14`、`diamond14-standard`、`svg` |

`POST /api/lines` 接受自备格点场，缺测用 `null`：

```json
{
  "lats": [20, 20.5, "…"], "lons": [100, 100.5, "…"],
  "levels": { "850": { "z": ["gpm"], "t": ["℃"], "rh": ["%"], "u": ["m/s"], "v": ["m/s"] } },
  "surfacePressure": ["hPa，可选"],
  "format": "annotations"
}
```

## 作为库使用

```ts
import { analyze } from './src/lib/synoptic/analyze';

const { lines, centers } = analyze({
  lats, lons,                         // 等间距，不粗于 1.5°
  levels: {
    '500': { z, u, v },               // 槽线
    '850': { z, t, rh, u, v },        // 切变线、锋区
    surface: { z: mslp, u: u10, v: v10 },
  },
  surfacePressure,
});
```

各数组按“先纬度后经度”排列，缺测为 `NaN`。锋线朝向约定：沿点序行进，左侧为符号一侧，与 Micaps-system 的绘制函数一致。

## MICAPS 第 14 类编码

MICAPS 数据格式说明中 `4 = 静止锋、5 = 锢囚锋`，Micaps-system 的 `micapsFormat.ts` 写成了相反的 `4 = 锢囚锋、5 = 准静止锋`。因此导出分两种：

- **Micaps-system 编码**（`diamond14`）：给 Micaps-system 导入。
- **标准编码**（`diamond14-standard`）：给 MICAPS 和其他软件使用。标准编码没有切变线、辐合线，以槽线加文字标注表示。

## 测试

```bash
npx tsx --test tests/*.test.ts      # 26 项，离线
npx tsx scripts/verify/verify.ts wpc limit=10   # 与人工分析对比，需联网，另有 jma、cma
```

GRIB2 解码结果已与 ECMWF eccodes 逐点核对，4 个场完全一致。

## 目录

| 路径 | 内容 |
| --- | --- |
| `src/lib/synoptic/` | 识别算法 |
| `src/lib/gfs/` | GFS 下载与 GRIB2 解码 |
| `src/lib/micaps/` | MICAPS 4、11、14 类读写，与 Micaps-system 的数据转换 |
| `src/lib/chart/` | 投影、天气符号、底图 |
| `src/components/`、`src/app/` | 工作台与接口 |
| `integration/` | Micaps-system 补丁与安装脚本 |
| `scripts/verify/` | 与人工分析对比的检验脚本 |

## 资料与底图

- GFS：美国 NOAA 公开资料。检验所用的人工分析取自中央气象台、日本气象厅和美国 WPC 的公开产品，仓库只含时次清单，不含图片和提取结果。
- 海岸线：Natural Earth（公有领域）。中国国界、省界：阿里云 DataV.GeoAtlas。用 `python3 scripts/build-basemap.py` 可重新生成。
- 底图没有审图号，仅供内部分析。公开发布地图须改用带审图号的标准地图。
- 识别结果供预报员参考，不替代官方预报预警。
