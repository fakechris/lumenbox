/** Settings → Sandboxes → Private sites the browser may open (INV-2368). */
export const UI_BROWSER_SITES: Record<string, readonly [string, string]> = {
  "ui.bsites.embedded": ["这台机器和沙盒共享 root 权限。浏览器审批不能隔离沙盒内的程序，已停用签名放行。需要确认的操作请接管桌面完成。", "The host and sandbox share root access. Browser approvals cannot isolate programs in the sandbox. Signed approvals are disabled. Take over the desktop to complete actions that need confirmation."],
  "ui.bsites.title": ["浏览器可打开的内网站点", "Private sites the browser may open"],
  "ui.bsites.about": [
    "一个条目是确切的主机名、地址或 CIDR。主机名在每次连接时解析，只放行它当时解析到的内网地址。",
    "An entry is an exact host name, an address or a CIDR. A name is resolved on every connection, and only the private addresses it resolves to then are let through.",
  ],
  "ui.bsites.rule.personalOpen": [
    "在本机上，沙盒里的浏览器默认可以打开内网地址（10.x、172.16–31.x、192.168.x、100.64.x、fc00::/7）；打开上面的开关后，只打开列出的站点。",
    "On this computer, the browser in a sandbox opens private-network addresses (10.x, 172.16–31.x, 192.168.x, 100.64.x, fc00::/7) by default; turn on the switch above to open only the sites listed.",
  ],
  "ui.bsites.rule.personalListed": ["在本机上，沙盒里的浏览器只打开下面列出的内网站点。", "On this computer, the browser in a sandbox opens only the private sites listed below."],
  "ui.bsites.rule.organisation": ["在这个组织里，沙盒里的浏览器只打开管理员在下面列出的内网站点。", "In this organisation, the browser in a sandbox opens only the private sites an Admin lists below."],
  "ui.bsites.switch": ["只打开我列出的内网站点", "Only open private sites I list"],
  "ui.bsites.never": [
    "无论列表写什么，都不会打开：本机和沙盒自己的回环地址、云元数据服务和其他链路本地地址（169.254.0.0/16、fd00:ec2::254）、沙盒的控制端口、host.docker.internal 和沙盒的网关，以及集群的 API 服务器。",
    "Never opened, whatever the list says: this machine and the sandbox's own loopback, the cloud metadata service and other link-local addresses (169.254.0.0/16, fd00:ec2::254), the sandbox's control ports, host.docker.internal and the sandbox's gateway, and the cluster's API server.",
  ],
  "ui.bsites.docker": [
    "改动在沙盒浏览器的下一次操作时生效。经过出口中继的沙盒，由中继按同一列表判断。",
    "A change takes effect at the sandbox browser's next action. A sandbox behind an egress relay has the relay judge by the same list.",
  ],
  "ui.bsites.kubernetes": [
    "在 Kubernetes 上，列表里的地址和 CIDR 也写进沙盒的网络策略（agentbox-browser-sites），对沙盒里的所有进程生效。网络策略只认地址：主机名要同时列出它的地址或 CIDR，否则集群网络会挡住。需要支持 NetworkPolicy 出站规则的 CNI。",
    "On Kubernetes, the addresses and CIDRs in the list are also written into the sandboxes' network policy (agentbox-browser-sites), and apply to every process in a sandbox. A network policy knows addresses only: list a name's addresses or CIDR as well, or the cluster's network blocks it. This needs a CNI that enforces NetworkPolicy egress.",
  ],
  "ui.bsites.none": ["还没有列出站点。", "No sites listed."],
  "ui.bsites.add": ["添加", "Add"],
  "ui.bsites.placeholder": ["例如 intranet.example.com 或 10.20.0.0/16", "e.g. intranet.example.com or 10.20.0.0/16"],
  "ui.bsites.remove": ["移除{site}", "Remove {site}"],
};
