# claude-canvas — Auto-layout v3 Build Brief (Claude Code için)

> v3'ün ilk özelliği: oto-layout. Yoğun seviyelerdeki karmaşayı çözer — kutuların
> yerini artık Claude tahmin etmiyor, dagre hesaplıyor. Branch:
> **feature/auto-layout-v3** (main'e dokunma). Repo: github.com/SMutaf/claude-canvas.
> MVP + drill-down v1 + v2-fixler bitti varsayılıyor.

## Fikir
Şu an kutuların x/y'sini Claude tahmin ediyor → yoğun diyagramlar karışıyor
(çizgiler kesişiyor, kutular sıkışıyor). Oto-layout bu tahmin katmanını bir
algoritmayla değiştirir: dagre, kanonik şemanın nodes + edges(from→to) bilgisinden
grafı kurup kutuları düzgün dizer (bağlıları yakın, akışı takip eden katmanlar).
Bağlantı bilgisi zaten şemada, Claude'un ekstra bir şey vermesine gerek yok.

## Locked kararlar
- Motor = **dagre** (@dagrejs/dagre). Takılıp-çıkarılabilir bir KATMAN olarak kur
  (girdi: x/y'siz kanonik şema → çıktı: konumlu şema). İleride elk'e geçmek yeniden
  yazım gerektirmesin.
- **Tam devir:** Claude artık x/y YAZMAZ. Kanonik şemada x/y opsiyonel olur;
  konumları tamamen dagre belirler. Claude düzene sadece graf yapısıyla (edges)
  etki eder.
- dagre yalnızca **düğüm yerleşimi** için. Oklar tldraw'ın kendi yönlendirmesiyle,
  etiketler v2'deki F3 düzeltmesiyle çiziliyor — dagre'ye kenar yönlendirme yükü
  bindirme.
- **Elle taşıma koruması (kritik):** layout SADECE (a) boş tuvale ilk çizimde ya da
  (b) açık "yeniden diz" komutunda çalışır. Bir düzenleme render'ında MEVCUT
  düğümler (id'siyle) o anki konumunu KORUR; yalnızca YENİ düğümler otomatik
  yerleştirilir. Kullanıcının taşıdığı kutu asla kendiliğinden yerinden oynamaz.
- Renk kodlamasını, drill-down navigasyonunu, Fix 1 seviye-başına stale korumasını,
  iki aracı, token disiplinini BOZMA.

## KAPSAM DIŞI (sonraki)
Claude'un yapısal ipuçları vermesi (grup/rank/kök) — A yetersiz kalırsa sonra
eklenir, şimdi değil. Ayrıca: seviyeler arası farkındalık (v3'ün ikinci parçası,
ayrı), kod-önizleme yaprağı, geçmiş/undo, delta, çiz→frontend. Tasarımı engelleme
(yeni alanlar opsiyonel, id'ler sabit).

## İnşa sırası (sırayla, her adımda dur ve doğrula)
- **L0 — dagre katmanı:** saf fonksiyon, x/y'siz kanonik şema → dagre (node + edge)
  → konumlu şema. Tek sorumluluğu yerleştirme, tak-çıkar. *Doğrulama:* örnek şema
  girince makul x/y'lerle dönüyor; birim testi.
- **L1 — render'a bağla:** render_canvas'ta, çizmeden önce şema bu katmandan geçsin;
  Claude x/y göndermese de düzgün diziliyor. Kanonik şemada x/y opsiyonel.
  *Doğrulama:* x/y'siz şema gönder → ekranda düzgün yerleşim; yoğun (cafe L1)
  diyagram eski karmaşadan belirgin temiz.
- **L2 — yeniden-diz + elle taşıma koruması:** layout yalnızca ilk çizim / açık
  "yeniden diz"de çalışsın. Düzenleme render'ında mevcut düğümler id'siyle konumunu
  korusun, sadece yeni düğümler otomatik yerleşsin. *Doğrulama:* bir kutuyu taşı →
  Claude bir düğüm eklesin → taşıman bozulmuyor, yeni kutu otomatik yerleşiyor;
  "yeniden diz" deyince hepsi temiz diziliyor.
- **L3 — rötuş:** dagre ayarları (yön, katman/düğüm aralığı), çok büyük diyagramda
  makul davranış, araç açıklamalarına "artık x/y yazma, layout otomatik" notu.
  *Doğrulama:* araç açıklaması güncel; büyük diyagram taşmıyor.

---

## PROMPT (Claude Code'a bunu ver)

```
claude-canvas'ta MVP + drill-down v1 + v2-fixler bitti. Şimdi v3'ün ilk özelliği:
OTO-LAYOUT. feature/auto-layout-v3 branch'inde çalış, main'e dokunma. Brief bu
dosyada; oku ve uy.

Sorun: kutuların x/y'sini şu an Claude tahmin ediyor, yoğun diyagramlar karışıyor.
Çözüm: dagre (@dagrejs/dagre) konumları hesaplasın.

Locked kararlar: (1) Motor dagre, takılıp-çıkarılabilir bir KATMAN olsun (x/y'siz
kanonik şema → konumlu şema); ileride elk'e geçiş yeniden yazım gerektirmesin.
(2) TAM DEVİR: Claude artık x/y YAZMAZ (kanonik şemada x/y opsiyonel olur), konumu
tamamen dagre belirler; bağlantıları şemanın edges(from→to) listesinden okur, Claude
ekstra bir şey vermez. (3) dagre yalnızca düğüm yerleşimi için; oklar tldraw
yönlendirmesiyle, etiketler mevcut F3 ile. (4) ELLE TAŞIMA KORUMASI: layout sadece
boş tuvale ilk çizimde ya da açık "yeniden diz" komutunda çalışır; düzenleme
render'ında mevcut düğümler id'siyle konumunu KORUR, sadece yeni düğümler otomatik
yerleşir. (5) renk kodlaması, drill-down navigasyonu, Fix 1 seviye-başına stale
koruması, iki araç, token disiplini BOZULMAZ.

Şu sırayla, her adımı tek başına doğrula, DUR ve doğrulamayı göster, onay almadan
sonrakine geçme:
L0 dagre katmanı (saf fonksiyon: x/y'siz şema → dagre → konumlu şema, birim testi).
L1 render_canvas'ta çizmeden önce şemayı bu katmandan geçir; x/y opsiyonel; x/y'siz
şema düzgün diziliyor (yoğun cafe diyagramı eski karmaşadan temiz).
L2 layout yalnızca ilk çizim / "yeniden diz"de; düzenlemede mevcut düğüm konumunu
korur, sadece yeni düğüm otomatik yerleşir.
L3 rötuş: dagre ayarları, büyük diyagram davranışı, araç açıklamasına "x/y yazma,
layout otomatik" notu.

Kapsam dışı (yapma): Claude'un yapısal ipuçları vermesi, seviyeler arası farkındalık,
kod yaprağı, geçmiş/undo, delta. Tasarımı engelleme (yeni alanlar opsiyonel, id'ler
sabit). Önce planını bir cümleyle özetle; L0'dan başla.
```