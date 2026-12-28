/**
 * EventRoom Durable Object — イベント単位の直列化ポイント（M1 骨格）
 *
 * 役割（v3 設計準拠）:
 * - 照合・冪等判定（受付ログは LEDGER に追記。DO はイベント中の冪等キャッシュ）
 * - 印刷キューはメモリのみ（券面スナップショット = PII → 恒久保存しない、終了時破棄）
 * - RUNNER への SSE 配信（M4 で完成。M1 はストリーム接続とハートビートの受け口）
 *
 * 注意: メモリのみのため DO 再起動（eviction）でキューは消える。
 * 冪等性の「正」は LEDGER の受付ログなので、キュー喪失は「印刷し忘れ」として
 * RUNNER の管理画面（リプリント）と SCAN のためた記録で回復する（runbook 準拠）。
 */

import type { TicketDesign } from "./sheets";

export interface PrintJob {
  id: string;
  /** 券面スナップショット（しめい・カテゴリ・窓口・到着時刻など）。PII のためメモリのみ */
  fields: Record<string, string>;
  /** 券面デザイン（HUB が解決して同梱・RUNNER が描画に使う）。未設定なら RUNNER 既定 */
  design?: TicketDesign;
  createdAt: number;
  status: "pending" | "printed" | "failed";
}

type SSEClient = {
  writer: WritableStreamDefaultWriter<Uint8Array>;
  id: string;
};

export class EventRoom {
  #queue: PrintJob[] = [];
  #seen = new Set<string>(); // 冪等キャッシュ（受付済み番号）
  #sseClients: Set<SSEClient> = new Set();

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    switch (url.pathname) {
      case "/queue":
        return Response.json({ jobs: this.#queue });

      case "/stream": {
        // RUNNER 向け SSE（M4 で完善）。M1 は接続成立とハートビートの受け口
        const encoder = new TextEncoder();
        const clientId = crypto.randomUUID();

        const stream = new TransformStream<Uint8Array, Uint8Array>();
        const writer = stream.writable.getWriter();
        const client: SSEClient = { writer, id: clientId };
        this.#sseClients.add(client);

        // 接続確認しやすくするためにハートビートを即時送る
        void writer.write(encoder.encode(`: hello ${clientId}\n\n`)).catch(() => {});

        const keepalive = setInterval(() => {
          void writer.write(encoder.encode(": ping\n\n")).catch(() => {});
        }, 15_000);

        request.signal.addEventListener("abort", () => {
          clearInterval(keepalive);
          this.#sseClients.delete(client);
          void writer.abort().catch(() => {});
        });

        return new Response(stream.readable, {
          headers: {
            "Content-Type": "text/event-stream",
            "Cache-Control": "no-cache",
          },
        });
      }

      case "/enqueue": {
        // 記録確定後の印刷ジョブ投入（M3 の受付フローから呼ばれる）。
        // design は HUB が解決して同梱する券面デザイン（P2/P3・2026-12-26）。
        const body = (await request.json()) as { id?: string; fields?: Record<string, string>; design?: TicketDesign };
        const job: PrintJob = {
          id: body.id ?? crypto.randomUUID(),
          fields: body.fields ?? {},
          design: body.design,
          createdAt: Date.now(),
          status: "pending",
        };
        this.#queue.push(job);
        this.#broadcast(job);
        return Response.json({ ok: true, job });
      }

      case "/status": {
        // RUNNER からの印刷結果更新（M4 で完成）
        const body = (await request.json()) as { id?: string; status?: "printed" | "failed" };
        const job = this.#queue.find((j) => j.id === body.id);
        if (!job) return Response.json({ ok: false, error: "job not found" }, { status: 404 });
        job.status = body.status ?? "failed";
        return Response.json({ ok: true, job });
      }

      case "/seen": {
        // 冪等確認（読み取りのみ）
        const id = url.searchParams.get("id");
        return Response.json({ seen: id ? this.#seen.has(id) : false });
      }

      case "/seen-list": {
        // 受付済み番号の一覧（受付画面の「印刷済み」バッジ表示用・2026-12-28）。
        // 読み取りのみ・メモリ因此し DO 再起動で消える（冪等性の正は LEDGER 受付ログ）。
        return Response.json({ ids: [...this.#seen] });
      }

      case "/claim": {
        // 冪等保証（アトミックなチェック&セット）。DO は直列実行なので競合しない。
        // 内部（HUB worker）からのみ使用。外部公開しないこと（proxy で遮断）。
        const id = url.searchParams.get("id");
        if (!id) return Response.json({ error: "id required" }, { status: 400 });
        const isNew = !this.#seen.has(id);
        if (isNew) this.#seen.add(id);
        return Response.json({ claimed: isNew, id });
      }

      case "/job": {
        // 単一ジョブ照会（SCAN の印刷状態ポーリング用）
        const id = url.searchParams.get("id");
        const job = this.#queue.find((j) => j.id === id);
        if (!job) return Response.json({ error: "job not found" }, { status: 404 });
        return Response.json({ job });
      }

      default:
        return Response.json({ error: "unknown path" }, { status: 404 });
    }
  }

  /** 印刷キュー更新を SSE クライアント（RUNNER）へ配信 */
  #broadcast(job: PrintJob): void {
    const encoder = new TextEncoder();
    const payload = `event: print_job\ndata: ${JSON.stringify(job)}\n\n`;
    for (const client of this.#sseClients) {
      void client.writer.write(encoder.encode(payload)).catch(() => {
        this.#sseClients.delete(client);
      });
    }
  }

  /** 受付番号を冪等キャッシュに記録（M3 で LEDGER 受付ログと併用） */
  markSeen(id: string): void {
    this.#seen.add(id);
  }
}