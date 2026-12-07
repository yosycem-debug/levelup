# 🎄 Yılbaşı Çekilişi 🎁

Arkadaş grupları için mobil uyumlu, Türkçe **Secret Santa** (gizli hediye çekilişi) uygulaması.

Herkes siteyi kendi telefonundan açar ve adını yazar. Grup lideri "Çekilişi Başlat" dediğinde her kişi
kendi telefonunda **sadece kime hediye alacağını** görür. Eşleştirme sunucuda yapılır ve hiçbir eşleşme
başka birinin tarayıcısına gönderilmez; lider dahil kimse tüm listeyi göremez.

## Özellikler

- Yeni oda oluşturma (oluşturan kişi grup lideri olur), 6 haneli oda kodu ve paylaşılabilir link
- WhatsApp'ta paylaş / kopyala (telefonda sistem paylaşım menüsü açılır)
- Lider ekranında katılımcı listesi her 3 saniyede kendiliğinden güncellenir (sadece isimler)
- Lider, çekilişten önce yanlış katılan birini listeden çıkarabilir
- En az 3 kişi olunca "Çekilişi Başlat", onay penceresiyle
- Hediye kutusu açılma animasyonu + konfeti ile sonuç
- Her cihaza gizli bir token verilir ve `localStorage`'da saklanır; sayfa yenilenince veya site tekrar
  açılınca kişi sonucunu yeniden görür
- Aynı isim iki kez girilemez (büyük/küçük harf farkı da sayılmaz); çekilişten sonra katılım kapanır
- İsteğe bağlı hediye bütçesi ve hediyeleşme tarihi (herkese görünür, lider sonradan değiştirebilir)
- Yağan kar animasyonu, gece mavisi/kırmızı/altın renkler, önce mobil tasarım

## Dosyalar

```
public/
  index.html   Tek sayfa arayüz
  style.css    Tasarım
  app.js       Uygulama mantığı (ek kütüphane yok)
  config.js    Supabase adresi ve anon anahtarı  ← bunu doldurun
supabase/
  schema.sql   Tablolar, güvenlik ayarları ve sunucu fonksiyonları
```

## Kurulum (yaklaşık 10 dakika)

### 1. Supabase projesi

1. <https://supabase.com> adresinden ücretsiz hesap açın ve **New project** ile bir proje oluşturun.
2. Sol menüden **SQL Editor → New query** açın, `supabase/schema.sql` dosyasının tamamını yapıştırıp **Run** deyin.
3. **Project Settings → API** (veya **API Keys**) sayfasından şunları kopyalayın:
   - **Project URL** (ör. `https://abcd1234.supabase.co`)
   - **anon public** anahtarı (yeni projelerde **publishable** anahtar, `sb_publishable_...`)

### 2. `public/config.js`

```js
window.CEKILIS_CONFIG = {
  SUPABASE_URL: "https://abcd1234.supabase.co",
  SUPABASE_ANON_KEY: "eyJhbGciOi...",
};
```

Anon/publishable anahtar tarayıcıda durmak üzere tasarlanmıştır, gizli değildir. **`service_role` /
`secret` anahtarını asla buraya yazmayın.**

### 3. Yayınlama

`public/` klasörü düz statik dosyalardır; herhangi bir statik barındırma yeterlidir:

- **GitHub Pages:** Depo ayarlarında **Settings → Pages → Source: GitHub Actions** seçin.
  `main` dalına her gönderimde `.github/workflows/pages.yml` siteyi yayınlar.
- **Netlify:** <https://app.netlify.com/drop> sayfasına `public` klasörünü sürükleyip bırakın.
- **Vercel / Cloudflare Pages:** Çıktı klasörü olarak `public` seçin, derleme komutu gerekmez.

Yerelde denemek için: `npx serve public` (veya `python3 -m http.server -d public`).

## Güvenlik nasıl sağlanıyor?

- `rooms`, `participants` ve `assignments` tablolarında **Row Level Security açık ve hiç policy yok**;
  ayrıca `anon`/`authenticated` rollerinin tablo yetkileri geri alınmıştır. Yani tarayıcı tablolara
  doğrudan hiçbir şekilde erişemez (okuyamaz, yazamaz).
- Tarayıcı yalnızca `schema.sql` içindeki RPC fonksiyonlarını çağırabilir. Her fonksiyon gizli token'ı
  kontrol eder:

  | Fonksiyon | Kim çağırabilir | Ne döner |
  |---|---|---|
  | `create_room` | herkes | oda kodu + liderin token'ı |
  | `room_info` | herkes (kodu bilen) | durum, bütçe, tarih, kişi sayısı (isim yok) |
  | `join_room` | herkes, çekilişten önce | kendi token'ı |
  | `room_state` | odadaki kişiler | isim listesi, kendi adı, lider mi |
  | `update_room`, `remove_participant`, `start_draw` | sadece lider | — |
  | `my_assignment` | odadaki kişiler | **sadece kendi** alıcısının adı |

- Eşleştirme `start_draw` içinde veritabanında yapılır: katılımcılar rastgele sıralanır ve herkes
  sıradakine hediye alır (sonuncu ilkine). Bu tek döngü sayesinde kimse kendini çekemez; herkes tam olarak
  bir kişiye verir ve bir kişiden alır. Çekiliş sırasında oda satırı kilitlendiği için aynı anda gelen bir
  katılım isteği çekilişe karışamaz.
- Token, sunucuda üretilen rastgele bir UUID'dir ve sadece o cihazın `localStorage`'ında tutulur.
  Telefonunu değiştiren ya da tarayıcı verisini silen kişi sonucunu tekrar göremez; bu yüzden sonucu
  gördükten sonra not almasını önerin.

> Not: Veritabanının sahibi (Supabase panelinde oturum açan siz) tabloları panelden görebilir.
> "Lider dahil kimse göremez" kuralı uygulamayı kullanan kişiler içindir. Kimse bakmasın istiyorsanız
> paneli açmayın 🙂

## Bakım (isteğe bağlı)

Eski odaları silmek için SQL Editor'da:

```sql
delete from public.rooms where created_at < now() - interval '60 days';
```

(Katılımcılar ve eşleşmeler `on delete cascade` ile birlikte silinir.)
