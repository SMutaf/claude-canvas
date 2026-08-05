# Görsel Tuval ↔ CLI Köprüsü — İnşa Brief'i (Claude Code için)

> Bu dosyayı Claude Code'a (terminal / desktop) bir proje brief'i olarak ver.
> Aşağıdaki "PROMPT" bölümünü doğrudan yapıştırabilirsin; üstteki bölümler
> senin referansın için. Claude Code adımları (milestone) sırayla yapmalı ve
> her adım sonunda durup senden onay almalı.

---

## 1. Amaç

Claude Code (CLI) ile entegre çalışan, tarayıcıda açılan bir **görsel tuval**.
İki yönlü çalışır:

- **CLI → Tuval:** Kullanıcı "şu mimariyi çiz ve tuvalde göster" dediğinde
  (ya da Claude'un önerdiği bir mimariyi onayladığında), Claude bir diyagram
  üretir ve tuvale bastırır.
- **Tuval → CLI:** Kullanıcı tuvalde kutu/ok/not çizer veya Claude'un çizdiği
  diyagramı düzenleyip üstüne not bırakır; "Gönder" butonuna basınca bu Claude'a
  context olarak geri gider.

Amaç, kullanıcının zihnindeki mimariyi Claude'a aktarmasını kolaylaştırmak —
kullanıcıyı veri girişi memuru yapmak değil.

---

## 2. Teknoloji (kilitli)

Baştan sona **TypeScript / Node.js**, tek repo.

**Tuval (frontend, tarayıcı):**
- React + `tldraw` SDK (sonsuz tuval motoru)
- Vite (derleme)
- Tarayıcının yerleşik WebSocket API'si (köprüyle konuşma)

**Köprü (backend, TEK uzun-ömürlü süreç, üç işi birden görür):**
- Node.js + TypeScript
- `@modelcontextprotocol/sdk` — MCP sunucusu (`McpServer` +
  `StreamableHTTPServerTransport`, Claude Code'un `--transport http`'siyle uyumlu)
- Express — MCP endpoint'ini barındırır + derlenmiş tuval sayfasını statik sunar
- `ws` — tarayıcı ile köprü arasındaki canlı websocket hattı

**Ortak:**
- Kanonik şema **bir kez Zod ile** tanımlanır; tek doğruluk kaynağıdır
  (`render_canvas` girdi doğrulaması + `get_canvas` çıktısı + tuval tipleri).

**Dağıtım:** tek npm paketi, `npx` ile başlar.

---

## 3. Kanonik Şema (v1, kilitli)

Sistemdeki tek ortak dil. Tuval, Claude ve köprü hep bunu konuşur.

```json
{
  "version": 1,
  "nodes": [
    { "id": "n1", "label": "Users", "hint": { "paths": [], "note": "" }, "x": 120, "y": 80 }
  ],
  "edges": [
    { "id": "e1", "from": "n1", "to": "n2", "label": "bire-çok", "directed": false }
  ],
  "notes": [
    { "id": "note1", "text": "Burası ikiye bölünse?", "target": "n1", "x": 300, "y": 200 }
  ]
}
```

Alanlar:
- **node** = `{ id, label, hint: { paths: string[], note: string }, x, y }`
- **edge** = `{ id, from, to, label?, directed }`
  - `directed: true` → ok (akış). `directed: false` → düz çizgi (ERD ilişkisi).
  - kardinalite (`"bire-çok"`, `"1:N"`) `label`'a yazılır — ayrı alan yok.
- **note** = `{ id, text, target?, x, y }` — `target` varsa bir düğüme/oka bağlı,
  yoksa serbest yüzer.

`id` her şeyde zorunlu ve **tldraw şekil id'siyle aynı** tutulur (ayrı eşleme
tablosu yok). Bu, iki yönlü senkronun bel kemiğidir.

---

## 4. Mimari

```
Claude Code (CLI)  <--MCP/HTTP-->  [KÖPRÜ: tek Node süreci]  <--WebSocket-->  Tarayıcı (tldraw tuval)
```

**Köprü iki MCP aracı sunar (sadece bu ikisi):**

1. `get_canvas` — tuvaldeki güncel kanonik şemayı döndürür.
   Açıklaması: "Kullanıcı tuvaline/gönderdiği diyagrama atıfta bulunduğunda çağır."
2. `render_canvas(schema)` — verilen kanonik şemayı tuvale çizmek üzere iter.
   `inputSchema`'sı = kanonik Zod şeması. Açıklaması: "Kullanıcı bir diyagramı
   tuvalde görmek/çizmek istediğinde, YA DA önerdiğin bir mimariyi onayladığında
   çağır."

**Websocket mesajları (bir avuç):**
- Köprü → Tarayıcı: `{ type: "draw", schema: {...} }`
- Tarayıcı → Köprü: `{ type: "schema", schema: {...} }`
- Baştan bağlantı el sıkışması (`{ type: "hello" }` benzeri).

**Adaptör (tuval tarafı):**
- `schemaToCanvas(schema, editor)` — şema → tldraw şekilleri. node = etiketli
  dikdörtgen (meta ile "node" işaretli), edge = ok (directed) / düz çizgi
  (undirected) + iki uca binding, note = not şekli.
- `canvasToSchema(editor)` — store'daki şekilleri okuyup kanonik şemaya çevirir.

---

## 5. Kritik Kurallar (bunları ihlal etme)

1. **Token disiplini / tek-seferlik:** Sürekli senkron YOK. "Gönder" butonu
   şemayı köprüde *sahneler* (stage), Claude'un context'ine otomatik enjekte
   ETMEZ. Claude `get_canvas`'ı yalnızca kullanıcı tetiklediğinde çağırır.
   `render_canvas` otomatik ateşlenmez — sadece kullanıcı isteği/onayıyla.
2. **Boş hint = eksik veri değil.** Boş `hint`, "bu kutunun anlamını etiketten
   ve kod tabanından çıkar" demektir. Bunu `get_canvas`'ın araç açıklamasına ve
   döndürdüğü yükün başına yaz. Asla "hata/eksik" muamelesi yapma.
3. **Sözleşme araçlarda taşınır:** Şema okuma sözleşmesini araç
   açıklamalarına + döndürülen yüke göm. MCP resources/prompts kanallarına
   güvenme (Claude Code hepsini tüketmeyebilir).
4. **Tek oturum, tek proje.** Çoklu oturum/işbirliği YOK.
5. **Kurulum iki adım:** `npx <araç>` ile süreci başlat + bir kez
   `claude mcp add --transport http canvas http://localhost:<port>/mcp`.
   Mümkünse kurulum betiği proje `.mcp.json`'ını kendisi yazsın.

---

## 6. MVP Kapsamı

**İÇERİDE:** 3 şablon parça (kutu, ok, not); iki yönlü tek-seferlik akış;
`get_canvas` + `render_canvas`; websocket köprüsü; iki adımlı kurulum.

**DIŞARIDA (v2 — şimdi YAPMA):** çiz→frontend yönü; referans resim yükleme;
canlı/otomatik senkron; çoklu kullanıcı; kutunun `type` özelliği
(database/service ayrımı); grup/konteyner kutu; swimlane; özel tldraw şekilleri;
kutu içi alanlar (`node.fields[]` — ERD sütun/PK-FK detayı). Şema bunlara
sonradan kırılmadan genişleyebilecek şekilde tasarlandı.

---

## 7. İnşa Sırası (milestone — sırayla, her adımda dur ve onay al)

- **M0 — İskelet:** Tek repo + TS config. Köprü süreci ayağa kalkıyor, boş bir
  sayfa sunuyor, MCP endpoint iki aracı (stub) gösteriyor.
  *Doğrulama:* `claude mcp add` çalışıyor, oturumda `/mcp` her iki aracı listeliyor.
- **M1 — Kanonik şema:** v1 şemasını Zod ile tek yerde tanımla.
- **M2 — Tuval çiziyor (tek yön, Claude yok):** React+tldraw uygulaması +
  `schemaToCanvas`. Sabit (hardcoded) customer-DB örneğini besle.
  *Doğrulama:* 4 kutu + "bire-çok" yazan yönsüz ilişki çizgileri ekranda.
- **M3 — `render_canvas` uçtan uca (Claude → tuval):** MCP aracı → köprü →
  websocket → tuval çiziyor.
  *Doğrulama:* "draw me a basic customer database schema and show it with tldraw"
  komutu tuvalde ERD'yi çiziyor. **İlk gerçek demo.**
- **M4 — `canvasToSchema` + "Gönder" (tuval → Claude):** tldraw store'u geri
  oku, "Gönder" şemayı köprüde sahnele, `get_canvas` onu döndürsün.
  *Doğrulama:* Tuvale kutu çiz, Gönder'e bas, Claude'a "tuvalimde ne var?" diye sor.
- **M5 — Notlar + hint UI + tam döngü:** not şekli; bir kutu seçilince kenarda
  hint girme + not yazma paneli; anotasyonların geri gitmesi.
  *Doğrulama:* Claude'un çizdiği diyagrama not bırak, Gönder, Claude notu görüp
  tartışsın.
- **M6 — Paketleme/kurulum cilası:** `npx` girişi, `.mcp.json` yazımı, port
  yönetimi, araç açıklamalarını (boş-hint sözleşmesi + niyet-kapılama) düzgün yaz.

---

## 8. PROMPT (Claude Code'a bunu ver)

```
Bir proje inşa edeceğiz: Claude Code (CLI) ile entegre çalışan, tarayıcıda
açılan iki yönlü bir görsel tuval. Detaylı brief bu dosyada — oku ve ona uy.

Teknoloji kilitli: TypeScript/Node, tek repo. Tuval = React + tldraw + Vite.
Köprü = tek Node süreci: @modelcontextprotocol/sdk (McpServer +
StreamableHTTPServerTransport) + Express + ws. Kanonik şema bir kez Zod ile
tanımlanır (tek doğruluk kaynağı).

Köprü tam iki MCP aracı sunar: get_canvas ve render_canvas. render_canvas'ın
inputSchema'sı kanonik Zod şemasıdır. Tarayıcı ile köprü websocket üstünden
"draw" ve "schema" mesajlarıyla konuşur.

Şu kuralları ihlal etme: (1) sürekli senkron yok — "Gönder" şemayı köprüde
sahneler, Claude'un context'ine otomatik girmez; get_canvas yalnızca kullanıcı
tetikleyince çağrılır; render_canvas yalnızca kullanıcı isteği/onayıyla ateşlenir.
(2) boş hint = "etiketten ve kod tabanından çıkar" demektir, eksik veri değil —
bunu araç açıklamalarına ve döndürülen yüke göm. (3) tek oturum/tek proje.
(4) kurulum iki adım: npx + claude mcp add --transport http.

MVP dışı olanları (çiz→frontend, referans resim, canlı senkron, çoklu kullanıcı,
kutu type'ı, grup kutu, swimlane, özel şekiller, kutu içi alanlar) ŞİMDİ YAPMA;
şemayı bunlara kırılmadan genişleyebilecek şekilde kur.

Brief'teki M0→M6 inşa sırasını TAKİP ET. Her milestone'u tek başına
doğrulanabilir bir dilim olarak tamamla, sonra DUR ve bana doğrulama adımını
göster, onay almadan bir sonrakine geçme. M0'dan başla: repo iskeleti, TS
config, ayağa kalkan köprü süreci, ve iki aracı (stub) gösteren MCP endpoint.
Başlamadan önce planını bir cümleyle özetle.
```