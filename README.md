<p align="center"><img src="frontend/web/icon.svg" width="64" alt="GPU Nexus"></p>

# GPU Nexus

[English](README.en.md) · [部署指南](docs/DEPLOYMENT.md) · [迭代记录](CHANGELOG.md) · [MIT](LICENSE)

GPU Nexus 是面向推理团队的只读 GPU 集群看板。可以从一张繁忙的 GPU 追到占用它的模型，查看运行中请求、排队数和输出速度，也可以按整点对比不同节点的利用率。默认用模拟数据启动，无需 GPU、SSH 服务器或飞书账号。

![模拟集群总览，含吞吐趋势、GPU 排行和模型列表](docs/overview.png)

## 在本机试用

准备 Python 3.11+ 和 Node.js 18+，在仓库根目录运行。Windows PowerShell 将激活命令换成 `.\.venv\Scripts\Activate.ps1`，或者直接用 `.\.venv\Scripts\python.exe` 运行后续 Python 命令。

```sh
git clone https://github.com/wosansui/GPU-Nexus.git
cd GPU-Nexus
python -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements.txt
npm ci
npm run build
python backend/server.py
```

打开 [本机看板](http://127.0.0.1:8765/)。右上角的“模拟数据”表示当前使用 5 台虚拟节点，首次启动会生成一天的示例历史。

## 团队可以用它查什么

| 场景 | 入口 | 读数说明 |
| --- | --- | --- |
| 哪个模型占着这张卡 | GPU 监控 → 卡片详情 | 根据 GPU UUID、进程树和接口信息映射 |
| 有多少请求在等 | 模型部署、推理性能 | 优先使用引擎指标。TCP 连接数单独展示 |
| 哪些业务端口空闲 | 端口管理 | 只列配置范围内的端口，内部模型另作标注 |
| 显存或温度余量是否过低 | 告警中心 | 按连续有效采样触发，恢复时有缓冲 |
| 昨天中午至今天中午利用率如何 | 利用率日报 | 按有效采样时长加权，同时显示覆盖率 |

支持 SGLang、vLLM 和 vLLM-Omni。不同引擎与版本能提供的指标不同，缺失值显示为 `—`。看板不提供模型启动、重启或下线操作。

![按近 24 小时平均利用率排序的模拟日报](docs/report.png)

## 接入真实节点

从 [节点模板](config/nodes.example.json) 创建自己的配置，设置 `NEXUS_NODES` 指向该文件，再重启服务。目标机需要 Linux、NVIDIA 驱动和已验证的 SSH 别名。配置、历史数据、TLS 证书及飞书密钥留在自己的环境里。

### 显示模型入口

可在私有节点配置中添加可选的 `endpoint` 对象。用 `ip` 指定入口 IPv4，`ports` 将业务端口字符串映射到外部端口整数，例如 `{"8100": 9100}`。`scheme` 默认使用 `https`，也可设为 `http`。`prefix` 默认使用 `/v1`。

集群卡片合并相同 IP。模型列表隐藏地址，点击模型可查看详情。服务详情和端口管理只在节点在线、模型列表探测成功且端口已有映射时显示可复制的 Base URL。节点内探测无法证明公网实时可达。可用 `auth` 列出需要鉴权的业务端口字符串。只有在逐个比对其余入口的模型 ID 后，才填写可选的 `checked` 核验日期（YYYY-MM-DD）。配置的地址对所有获准查看看板的人可见，设置 `visible` 为 `false` 可让后端隐藏该节点的公网信息。请勿在配置中填入 API 密钥。

[部署指南](docs/DEPLOYMENT.md) 包含 Linux 常驻运行、Windows 启动、只读分享、日报定时发送和备份恢复。测试命令为 `python tests/run.py`。

## 目录

- `backend/` 提供 FastAPI、SSH 采集、SQLite 统计、单卡预警和飞书日报。
- `frontend/` 包含 React、ECharts 和样式源码，构建产物写入前端的 web 目录。
- `tests/` 使用合成样本测试采集解析、统计和发送逻辑。

[MIT License](LICENSE) · wosansui and GPU Nexus contributors
