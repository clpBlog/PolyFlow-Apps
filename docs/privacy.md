# PolyFlow 学生版隐私政策 · Privacy policy

Windows 桌面版 1.5.0（GitHub）及 1.5.1（Microsoft Store） · [English](#english)

[clpBlog](https://github.com/clpBlog) 维护的 PolyFlow 是独立学生项目，与香港理工大学没有官方隶属关系。本政策适用于 Windows 学生版及其手机配对功能。私服版、公开试玩网站由各自的运营者管理。

## 工作台和账号

首次启动可选「暂不连接」，直接使用本机待办、日程和离线校园漫游。工作台保存在这台电脑上，项目维护者不接收工作台副本，也不提供云端备份。应用没有广告或面向维护者的使用情况追踪。

- **课程与成绩**。登录学校 Canvas 后，应用可读取账号资料、课程、作业、提交状态、成绩、日历和课件，以显示截止日期、提供阅读和算分功能。也可单独连接 Canvas 日历订阅。订阅地址加密保存在本机。
- **邮箱**。连接 Outlook 后，应用可读取重要邮件、发件人、预览和时间。使用「邮件轻读」可保存邮件列表、打开的正文或手动粘贴的邮件，以便查阅和整理。
- **联网**。应用通过 HTTPS 连接学校、Canvas 和 Microsoft 的登录及内容服务。连接后可能定期自动刷新。相关服务可收到网络地址和会话信息。桌面端学校和 Outlook 登录窗口使用临时会话，退出应用后已同步的内容仍可留在本机。
- **登录选项**。可直接使用学校登录页，或让 PolyFlow 在本机代填 NetID 和密码。首次默认不保存密码。选择「系统加密保存」时使用操作系统的加密功能。**仅 GitHub 1.5.0 提供「本机明文保存」。选择该选项时，能读取文件或备份的人或程序也能读取密码。** 自动登录默认关闭，开启后应用可在启动或登录过期时向学校登录页提交保存的凭据。

### Microsoft Store 版 1.5.1

商店版默认不保存学校密码。若选择保存，应用只允许使用 Windows 系统加密。应用使用独立的本机工作区，加密保存学习记录、邮件副本、缓存的课件和个人偏好。加密依赖本机 Windows 用户账户，无法防止已取得该账户权限的软件访问解锁后的内容。使用者主动导出的文件和手机上的副本不受此加密保护。商店版不会自动导入或清理旧版数据。请在原设备上单独管理旧版数据。

系统加密保存学校账号密码后，可在「连接与设置」单独开启 Canvas 自动登录。学校要求二次验证时仍需手动完成。Outlook 使用临时会话，退出应用后需重新登录才能读取新邮件。

**AI 使用规则与本机筛查**。商店版 AI 仅用于学习和校园事务。禁止生成色情、暴力、涉毒、冒犯性或歧视性内容。PolyFlow 在本机自动筛查请求和生成结果。筛查无需额外服务或费用，不改变下文所述的 DeepSeek 数据传输和计费方式。筛查可能误判或遗漏，可通过应用中的「举报不当 AI 内容」反馈。反馈公开可见，请勿附上个人信息或密钥。

## 可选的 AI 与手机同步

**DeepSeek**。如果不希望向 DeepSeek 发送内容，请勿启用个人 API 密钥。保存的密钥由系统加密。保存并启用密钥后，或在后续启动中使用 AI、测试连接而解锁密钥后，应用可自动发送尚未翻译的课程、作业、课件、模块和待办标题等文字。请求直达 DeepSeek，计入你的账号用量。

生成摘要、自测题、译文或问答时，应用会按功能发送相关文本。工作台助手可根据所选范围附上近期对话、课程和作业信息、日程与待办及其备注、邮件或课件摘录。助手的「学习记忆」须逐条授权并在当次提问勾选后才会附上。只处理获准分享的材料，避免发送其他人的个人信息、秘密或敏感资料。

**手机配对**。默认关闭。开始配对后，电脑临时在所选局域网地址接收连接，使用配对码、设备标识和账号标识核对设备。请在可信的私人网络上核对两端六位数字后再批准。双方加密传输日程和待办，手机可接收重点邮件和邮件轻读副本。另行启用学习记录同步后还可交换课件笔记、重点、自测、作答和近期课件问答。课件原文件、工作台助手对话及学习记忆不参与配对同步。

手机另行申请并经电脑明确批准后，可一次性加密传送学校账号密码用于本次代填，或传送 DeepSeek 密钥供手机确认保存。断开后，手机上的数据和已保存的密钥副本仍保留。

## 查看、停止与删除

在相应页面查看和管理你的内容。在「连接与设置」中可断开服务、关闭自动登录、忘记账号密码、停止配对或移除 AI 密钥。清空邮件轻读、删除学习记忆和清空助手对话是独立操作。若需撤销所有设备使用的密钥，请在 [DeepSeek 平台](https://platform.deepseek.com/api_keys) 撤销。

工作台记录、设置、游戏进度、缓存及导出的文件可留存至被更新、清理或删除。GitHub 1.5.0 的部分内容以普通文件保存，请保护好电脑账号和备份。断开连接或卸载程序可能留下记录，特别是从 GitHub 下载的安装程序会保留用户数据。交出设备前，先[备份所需内容](start-here.md)，移除已保存的凭据，退出程序后清理此设备的 PolyFlow 应用数据及无需保留的导出文件。其他设备和服务商的副本须分别处理。

## English

This policy covers PolyFlow Student for Windows 1.5.0 (GitHub), 1.5.1 (Microsoft Store) and optional phone pairing. [clpBlog](https://github.com/clpBlog) maintains this independent student project. It is unaffiliated with The Hong Kong Polytechnic University. The self-hosted edition and the public campus demo are separate services.

### Workspace and accounts

Choose **Skip for now** to use local tasks, the calendar and the offline campus tour. The workspace stays on your computer. The maintainer receives no workspace copy, provides no cloud backup and does not use the app to serve ads or track usage.

- **Courses and grades.** Connecting Canvas lets the app retrieve account details, courses, assignments, submission status, grades, calendar entries and materials to show deadlines, display documents and calculate grades. You can also connect a Canvas calendar feed separately. Its subscription URL is encrypted locally.
- **Email.** Connecting Outlook lets the app read priority messages, senders, previews and timestamps. The mail reader can save message lists, an open message body or pasted text for later reading and organization.
- **Network access.** The app connects over HTTPS to university, Canvas and Microsoft services for authentication and content. Connected services may refresh periodically and can receive your network address and session information. The desktop sign-in windows use temporary sessions. Synced content may remain after you quit.
- **Sign-in options.** Use the university sign-in page directly or let PolyFlow fill in your NetID and password locally. The first sign-in defaults to saving neither. The encrypted option uses the operating system's encryption facilities. **Only GitHub 1.5.0 offers plain-text storage. With that option, anyone or any program able to read the file or a backup can read the password.** Automatic sign-in is off by default. Enabling it lets the app submit saved credentials to the university sign-in page on launch or when your session expires.

### Microsoft Store version 1.5.1

The Store version does not save university passwords by default. If you choose to save them, it requires Windows encryption. A separate local workspace encrypts study records, mail copies, cached course files and personal preferences at rest. Protection depends on your Windows user account. Software with access to that account may access unlocked content. The same protection does not extend to exported files or copies on a phone. The Store app does not automatically import or clear previous installations' data. Manage those copies separately on the original device.

After saving your university credentials with Windows encryption, you can separately enable automatic Canvas sign-in in Settings. You still need to complete any extra verification the university requires. Outlook uses a temporary session. After quitting the app, sign in again to read new mail.

**AI usage rules and on-device screening.** Use AI in the Store version only for study and campus tasks. Do not generate pornographic, violent, drug-related, offensive or discriminatory content. PolyFlow automatically screens requests and responses on this device. Screening requires no additional service or fee. DeepSeek data transfers and billing still apply as described below. Screening may block appropriate content or miss inappropriate content. Use **Report inappropriate AI content** in the app to flag either issue. Reports are public, so omit personal information and API keys.

### Optional AI and phone sync

**DeepSeek.** Leave the personal API key disabled to avoid sending content to DeepSeek. The operating system encrypts the saved key. Once you save and enable a key, or unlock it in a later session by using AI or testing the connection, the app may automatically send untranslated course, assignment, material, module and task labels for translation. Requests go directly to DeepSeek and count toward your account usage.

Summaries, quizzes, translations and answers send relevant text. Depending on the selected scope, the workspace assistant may include recent conversation, course and assignment details, calendar entries and tasks with their notes, and excerpts from mail or course materials. Study memory requires both permission for individual entries and selection for the current question. Only share material you have permission to send. Avoid other people's personal information, secrets and sensitive data.

**Phone pairing.** Pairing is off by default. When started, the computer temporarily accepts connections on the chosen local network address. Pairing codes and device and account identifiers help verify the connection. Use a trusted private network and compare the six digits on both screens before approval. The encrypted link syncs calendar entries and tasks and lets the phone receive copies of priority mail and the mail reader library. Optional study sync exchanges notes, highlights, quizzes, answers and recent questions and answers about materials. Original course files, workspace assistant chats and study memory stay out of pairing sync.

A separate phone request and explicit desktop approval allow a one-time encrypted transfer of university credentials for a single sign-in or of the DeepSeek key for the phone to confirm and save. Disconnecting leaves local copies on the phone.

### Access, retention and removal

View and manage records in their respective sections. In Settings, disconnect services, turn off automatic sign-in, forget credentials, stop pairing or remove the API key. Clearing the mail reader, deleting study memory and clearing assistant chat are separate operations. To revoke an API key across devices, use the [DeepSeek platform](https://platform.deepseek.com/api_keys).

Workspace records, preferences, game progress, caches and exports can persist until updated, cleared or deleted. Some records in GitHub 1.5.0 are ordinary files. Protect your computer account and backups. Disconnecting or uninstalling may leave records behind. The GitHub installer retains user data on uninstall. Before handing over a device, [back up important records](start-here.md), remove saved credentials, quit the app and clear its local application data and unneeded exports. Manage copies on other devices and data held by service providers separately.

## 服务商与联系 · Providers and contact

各服务商按照自己的政策处理收到的数据。Each provider handles data under its own policy.

[香港理工大学 / PolyU](https://www.polyu.edu.hk/en/privacy-policy-statement/) · [Canvas / Instructure](https://www.instructure.com/policies/product-privacy-policy) · [Microsoft](https://www.microsoft.com/en-us/privacy/privacystatement/) · [DeepSeek 开放平台 / Open Platform (Chinese)](https://cdn.deepseek.com/policies/zh-CN/deepseek-open-platform-privacy-policy.html)

隐私问题或不当 AI 输出可在 [GitHub Issues](https://github.com/clpBlog/PolyFlow-Apps/issues) 联系维护者。请简述所用版本、功能和问题类型。这里公开可见，请勿发布个人资料、密钥、登录信息、邮件、课件或未打码截图。

For privacy questions or to report inappropriate AI content, contact the maintainer through [GitHub Issues](https://github.com/clpBlog/PolyFlow-Apps/issues). Include the version, feature and issue category. Reports are public. Omit personal data, keys, credentials, email, course files and unredacted screenshots.
