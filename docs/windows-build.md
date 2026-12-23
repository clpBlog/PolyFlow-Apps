# Windows x64 安装包构建

维护者可以在 GitHub Actions 运行 [Windows x64 unsigned build](../.github/workflows/windows.yml)，核对某次提交生成的 NSIS 安装包。此流程只生成未签名的测试文件，不创建 GitHub Release，也不会提交签名请求。

## 从源码构建

1. 在默认分支确认要测试的提交，检查版本号、构建脚本和工作流改动。
2. 在仓库的 Actions 中选择 **Windows x64 unsigned build**，点击 **Run workflow** 并选择 `main`。其他分支会跳过此任务。
3. 核对运行页面的提交号。工作流固定检出该提交，在 GitHub 托管的 Ubuntu 环境里运行 JavaScript 和 Python 测试，再调用 `desktop/build.py` 与 `desktop/windows-installer.py`。工作流仅请求 `contents: read`，不需要配置签名密钥。
4. 从运行页面下载名称包含 `Windows-x64-unsigned`、提交号和尝试次数的构建产物。工作流请求保留 14 天。

## 核对下载文件

运行摘要显示 GitHub 产物编号和整个归档的 SHA-256。解压后，`BUILD.txt` 列出源码提交、工作流、运行记录、工具版本、测试项目和构建输入输出摘要。`SHA256SUMS.txt` 记录其中 Setup 文件的 SHA-256。

在解压后的目录执行以下 PowerShell 命令，核对安装包摘要与运行摘要中 Setup 对应的值是否相同。

```powershell
Get-FileHash -Algorithm SHA256 -Path .\PolyFlow-*-Windows-x64-Setup.exe
Get-Content .\SHA256SUMS.txt
```

构建脚本校验固定版本的 Electron 和 PDF.js 下载包。工作流还检查 ZIP 文件完整性、程序架构、打包源码与仓库的一致性，以及 NSIS 头部、长度和 CRC。摘要用于比对文件，不能证明发布者身份。此流程未覆盖 Windows 真机安装和卸载测试。

## 后续签名

签名服务获批后，按 [SignPath 的 GitHub 接入说明](https://docs.signpath.io/trusted-build-systems/github) 配置可信仓库和来源验证，限定可签名文件，并由维护者逐次审批。签名会更改文件内容，发布前应重新验证最终文件的 Authenticode 签名并生成新的 SHA-256 清单。
