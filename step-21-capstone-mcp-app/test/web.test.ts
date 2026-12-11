import { SELF, env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { ownerQuery } from "./pg";

function cookieFrom(res: Response): string {
  const list = typeof res.headers.getSetCookie === "function" ? res.headers.getSetCookie() : [res.headers.get("set-cookie") ?? ""];
  return list.map((c) => c.split(";")[0]).filter(Boolean).join("; ");
}

async function signUpAndCookie(email: string): Promise<{ userId: string; orgId: string; cookie: string }> {
  await SELF.fetch("http://localhost/api/auth/sign-up/email", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "Web", email, password: "password123" }),
  });
  const signIn = await SELF.fetch("http://localhost/api/auth/sign-in/email", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password: "password123" }),
  });
  const body = (await signIn.json()) as { user?: { id: string } };
  const org = await ownerQuery<{ organizationId: string }>(`SELECT "organizationId" FROM member WHERE "userId"=$1 LIMIT 1`, [body.user?.id]);
  return { userId: body.user!.id, orgId: org[0].organizationId, cookie: cookieFrom(signIn) };
}

describe("Step 21 web surface", () => {
  let orgA = "";
  let orgB = "";
  let cookieA = "";
  const productA = `Web Product A ${Date.now()}`;
  const productB = `Web Product B ${Date.now()}`;

  beforeAll(async () => {
    const mig = await SELF.fetch("http://localhost/migrate", { method: "POST", headers: { Authorization: `Bearer ${(env as any).MIGRATE_SECRET || "dev-only-migrate-secret"}` } });
    expect(mig.status).toBe(200);
    const a = await signUpAndCookie(`weba-${Date.now()}@example.com`);
    const b = await signUpAndCookie(`webb-${Date.now()}@example.com`);
    orgA = a.orgId; orgB = b.orgId; cookieA = a.cookie;
    for (const [org, name, pid] of [[orgA, productA, `web-a-${Date.now()}`], [orgB, productB, `web-b-${Date.now()}`]] as const) {
      await ownerQuery(`INSERT INTO categories (org_id, category_id, name) VALUES ($1,'cat-web','Web') ON CONFLICT DO NOTHING`, [org]);
      await ownerQuery(`INSERT INTO products (org_id, product_id, category_id, name, catalog_price) VALUES ($1,$2,'cat-web',$3,10) ON CONFLICT DO NOTHING`, [org, pid, name]);
      await ownerQuery(`INSERT INTO suppliers (org_id, supplier_id, name, terms_days) VALUES ($1,'sup-web','Web Supplier',30) ON CONFLICT DO NOTHING`, [org]);
      await ownerQuery(`INSERT INTO stock_items (org_id, product_id, supplier_id, on_hand, reorder_at, unit_cost) VALUES ($1,$2,'sup-web',5,2,4) ON CONFLICT (org_id, product_id) DO NOTHING`, [org, pid]);
    }
  }, 180000);

  it("serves a public landing page with working links", async () => {
    const res = await SELF.fetch("http://localhost/");
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain("Stockroom");
    expect(html).toContain("Get Started");
    expect(html).toContain("Sign In");
    expect(html).toContain("FAQ");
    expect(html).toContain('href="/sign-in"');
  });

  it("protects the app when there is no session", async () => {
    const res = await SELF.fetch("http://localhost/app", { redirect: "manual" });
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toContain("/sign-in");
  });

  it("renders the workspace with only the caller's company data", async () => {
    const res = await SELF.fetch("http://localhost/app?view=products", { headers: { Cookie: cookieA } });
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain(productA);
    expect(html).not.toContain(productB);
    expect(html).toContain("Dashboard");
    expect(html).toContain("Purchase Orders");
  });

  it("falls back to the dashboard for an unknown view", async () => {
    const res = await SELF.fetch("http://localhost/app?view=nope", { headers: { Cookie: cookieA } });
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("Dashboard");
  });

  it("applies a stock adjustment from the dashboard form", async () => {
    const product = await ownerQuery<{ product_id: string }>(`SELECT product_id FROM products WHERE org_id=$1 AND name=$2`, [orgA, productA]);
    const pid = product[0].product_id;
    const form = new URLSearchParams({ action: "adjust_stock", product_id: pid, delta: "3" });
    const res = await SELF.fetch("http://localhost/app?view=stock", {
      method: "POST",
      headers: { Cookie: cookieA, "content-type": "application/x-www-form-urlencoded" },
      body: form.toString(),
    });
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("Stock updated");
    const stock = await ownerQuery<{ on_hand: number }>(`SELECT on_hand FROM stock_items WHERE org_id=$1 AND product_id=$2`, [orgA, pid]);
    expect(stock[0].on_hand).toBe(8);
  });

  it("adds a product from the dashboard form", async () => {
    const form = new URLSearchParams({ action: "add_product", product_id: `web-new-${Date.now()}`, category_id: "cat-web", name: "Web New Product", catalog_price: "7" });
    const res = await SELF.fetch("http://localhost/app?view=products", {
      method: "POST",
      headers: { Cookie: cookieA, "content-type": "application/x-www-form-urlencoded" },
      body: form.toString(),
    });
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("Product web-new-");
    const rows = await ownerQuery<{ product_id: string }>(`SELECT product_id FROM products WHERE org_id=$1 AND name=$2`, [orgA, "Web New Product"]);
    expect(rows.length).toBe(1);
  });
});
