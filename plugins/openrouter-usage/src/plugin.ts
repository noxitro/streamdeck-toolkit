import { streamDeck, action } from "@elgato/streamdeck";

function fmt(tpl: string, vars: Record<string, string>): string {
  let x = tpl || "";
  for (const k in vars) {
    x = x.split("{{" + k + "}}").join(vars[k]);
  }
  return x;
}

@action("com.noxitro.streamdeck.openrouterusage.account")
class OpenRouterUsage extends Action<any> {
  private timer: any = null;
  private running: boolean = false;

  async onWillAppear(ev: any): Promise<void> {
    await this.update(ev);
    this.schedule(ev);
  }

  async onDidReceiveSettings(ev: any): Promise<void> {
    this.clear();
    await this.update(ev);
    this.schedule(ev);
  }

  async onKeyDown(ev: any): Promise<void> {
    await this.update(ev);
    this.clear();
    this.schedule(ev);
  }

  private clear(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  private schedule(ev: any): void {
    const st = (ev.payload && ev.payload.settings) || {};
    const intervalSec = parseInt(st.interval || "60", 10);
    const ms = Math.max(30000, Math.min(300000, isNaN(intervalSec) ? 60000 : intervalSec * 1000));
    this.clear();
    this.timer = setInterval(async () => {
      if (this.running) return;
      this.running = true;
      try {
        await this.update(ev);
      } catch (e: any) {
        try {
          const st = (ev.payload && ev.payload.settings) || {};
          const label = st.label || "OR";
          const errorFmt = st.errorFmt || "{{label}}: ERR";
          await ev.action.setTitle(fmt(errorFmt, { label, err: "INT" }));
        } catch (_) {}
      } finally {
        this.running = false;
      }
    }, ms);
  }

  private async update(ev: any): Promise<void> {
    const st = (ev.payload && ev.payload.settings) || {};
    const apiKey = st.apiKey || "";
    const label = st.label || "OR";
    const format = st.format || "{{label}}: {{rem}}/{{lim}} ({{pct}}%)";
    const errorFmt = st.errorFmt || "{{label}}: ERR";

    if (!apiKey) {
      await ev.action.setTitle(fmt(format, { label, rem: "-", lim: "-", used: "-", pct: "-", err: "" }));
      return;
    }

    try {
      const res = await fetch("https://openrouter.ai/api/v1/key", {
        headers: { Authorization: "Bearer " + apiKey },
      });
      if (!res.ok) {
        await ev.action.setTitle(fmt(errorFmt, { label, err: String(res.status) }));
        return;
      }
      const json: any = await res.json();
      const limit = json.data?.limit ?? 0;
      const usage = json.data?.usage ?? 0;
      const rem = Math.max(0, limit - usage);
      const pct = limit > 0 ? Math.round((usage / limit) * 100) : 0;
      await ev.action.setTitle(
        fmt(format, {
          label: String(label),
          rem: String(rem),
          lim: String(limit),
          used: String(usage),
          pct: String(pct),
          err: "",
        })
      );
    } catch (e) {
      await ev.action.setTitle(fmt(errorFmt, { label, err: "NET" }));
    }
  }
}

streamDeck.registerAction(new OpenRouterUsage());
