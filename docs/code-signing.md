# Code signing policy

**Draft for PolyFlow Student Edition on Windows.** The GitHub installers for v1.4.0 and v1.5.0 are unsigned. No SignPath approval or Microsoft Store certification is claimed. The process below is proposed for future releases.

## Responsibility

[clpBlog](https://github.com/clpBlog) maintains the [source repository](https://github.com/clpBlog/PolyFlow-Apps). The proposed committer, external contribution reviewer and release signing approver is [clpBlog](https://github.com/clpBlog). These roles are currently assigned to a single maintainer in this proposal. Every participant must use multi-factor authentication on GitHub and the signing service before signing is enabled.

## Proposed release process

1. Review changes to application code, dependencies, packaging scripts and workflows before release. A maintainer must review contributions from outside the trusted team.
2. Build the Windows x64 installer from a specific public Git commit using a verifiable hosted build. Verify pinned dependency checksums. Include upstream components under their own [licenses](../THIRD_PARTY.md) and preserve upstream signatures. Submit only eligible PolyFlow artifacts for signing.
3. Restrict signing to the approved repository, build workflow, release references and expected product and version metadata. A maintainer must verify the source revision, build results and artifact details and manually approve each signing request.
4. Verify the resulting Windows signature, certificate chain and timestamp. Compute the SHA-256 digest of the final file. Identify the exact signed files, expected publisher, version and corresponding source revision on the [release page](https://github.com/clpBlog/PolyFlow-Apps/releases). A file checksum alone does not authenticate its publisher.

The proposed signing service is [SignPath Foundation](https://signpath.org/terms). A future Microsoft Store submission would follow the Store's separate certification process. Verify each download against the release entry for that version.

## Privacy and reporting

The [privacy policy](privacy.md) explains local storage, optional school and email connections, AI requests, phone pairing and third-party data handling. Report a suspected mismatch through [GitHub Issues](https://github.com/clpBlog/PolyFlow-Apps/issues) using the public release tag, file name and observed publisher. Never post credentials, course data or other private information.

## Windows 代码签名政策草案

GitHub 上的 v1.4.0 和 v1.5.0 Windows 安装包均未签名。本草案不代表已通过 SignPath 或微软商店审核。

拟由维护者 [clpBlog](https://github.com/clpBlog) 负责提交、外部贡献审查和签名批准。启用签名前，所有参与者须在 GitHub 和签名服务开启多因素验证。计划从公开代码的指定提交自动构建并核验依赖，仅对符合条件的 PolyFlow 自有产物申请签名。每次申请均须人工批准。发布前核验签名、证书链和时间戳，并在发行页公布签名范围、发布者、源码版本及最终文件的校验值。

详见[隐私政策](privacy.md)。如发现下载文件与发行说明不符，请通过 [GitHub Issues](https://github.com/clpBlog/PolyFlow-Apps/issues) 提供公开版本号、文件名和显示的发布者。请勿上传私人资料。
