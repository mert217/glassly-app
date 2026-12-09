# Glassly Uygulaması — ai.glassly.biz

Glassly'nin web uygulaması ve bulutu. Tek bir Cloudflare Worker şunları sunar:

- **Web uygulaması** (`/`) — tarayıcıdan sohbet, hesap, ayarlar, 30 dilde arayüz
- **Hesaplar** (`/auth/*`) — e-posta + şifre ya da Google
- **Glassly Bulut** (`/v1/*`) — OpenAI uyumlu model havuzu
- Veriler **Cloudflare D1** veritabanında durur

Tanıtım sayfası, indirme bağlantıları ve masaüstü / Android uygulamaları [mert217/Glassly-AI](https://github.com/mert217/Glassly-AI) deposunda, `glassly.biz` adresinde.

## Yayına alma (GitHub → Cloudflare)

1. `wrangler.jsonc` içindeki `database_id` alanına mevcut `glassly-db` veritabanının kimliğini yaz (Cloudflare → Storage & databases → D1 → glassly-db). Böylece glassly.biz ile aynı hesaplar ve sohbetler kullanılır.
2. Cloudflare paneli → **Workers & Pages** → **Create application** → **Import a repository** → bu depoyu seç.
   - Project name: `glassly-app`
   - Build command: boş · Deploy command: `npx wrangler deploy`
3. Worker → **Settings** → **Variables and Secrets**: `GLASSLY_DEVELOPER` (e-posta|şifre-özeti) ve kullandığın model anahtarlarını **Secret** olarak ekle. Eski Worker'dakilerin aynısını gir; Cloudflare bunları kopyalamaz.
4. Worker → **Settings** → **Domains & Routes** → **Custom domain** → `ai.glassly.biz` (önce eski Worker'dan kaldır).
5. Google girişi için Google Cloud'daki Web istemcisinin **Authorized JavaScript origins** listesine `https://ai.glassly.biz` ekle.
6. Kontrol: `https://ai.glassly.biz/health` → `{"ok":true,...}`

## Model kaynakları

Anahtar şart değil: `cloudflare` (Workers AI, günlük ücretsiz kota) ve anahtarsız sağlayıcılar kendiliğinden çalışır. Daha fazla kapasite için aşağıdaki ücretsiz anahtarları **Secret** olarak ekleyebilirsin; eklemediğin sağlayıcı sessizce atlanır.

   | Secret adı | Sağlayıcı | Alınacağı yer |
   | --- | --- | --- |
   | `GROQ_KEY` | Groq | console.groq.com |
   | `GEMINI_KEY_1`, `GEMINI_KEY_2` | Google Gemini | aistudio.google.com |
   | `OPENROUTER_KEY` | OpenRouter (:free modeller) | openrouter.ai |
   | `CEREBRAS_KEY` | Cerebras | cloud.cerebras.ai |
   | `MISTRAL_KEY` | Mistral | console.mistral.ai |
   | `NVIDIA_KEY` | NVIDIA NIM | build.nvidia.com |
   | `HF_TOKEN` | Hugging Face | huggingface.co/settings/tokens |
   | `OLLAMA_KEY` | Ollama Cloud | ollama.com |
   | `SAMBANOVA_KEY` | SambaNova | cloud.sambanova.ai |
   | `ZAI_KEY` | Z.ai (GLM) | z.ai |
   | `COHERE_KEY` | Cohere (deneme anahtarı) | dashboard.cohere.com |
   | `DEEPSEEK_KEY` | DeepSeek | platform.deepseek.com (kullanım ücretli olabilir) |


## Ayarlar (`wrangler.jsonc` → `vars`, ya da panelden)

| Değişken | Varsayılan | Açıklama |
| --- | --- | --- |
| `GLASSLY_DAILY_LIMIT` | `50` | Günlük mesaj hakkı (geliştirici sınırsız); `0` = herkes sınırsız |
| `GLASSLY_TIMEZONE` | `Europe/Istanbul` | Günlük hakkın sıfırlandığı saat dilimi |
| `GLASSLY_GOOGLE_CLIENT_IDS` | masaüstü istemcisi | Kabul edilen Google istemci kimlikleri (virgüllü) |
| `GLASSLY_GOOGLE_WEB_CLIENT_ID` | boş | Doluysa web uygulamasında "Google ile devam et" görünür (Google Cloud'da **Web application** türünde istemci, Authorized JavaScript origins: `https://ai.glassly.biz`) |
| `GLASSLY_GOOGLE_REDIRECT` | boş | `1` ise telefonda/ana ekran uygulamasında Google girişi açılır pencere yerine tam sayfa yönlendirmeyle yapılır (beyaz ekran sorununu çözer). Google Cloud'da Web istemcisine **Authorized redirect URIs** olarak `https://ai.glassly.biz/auth/google/redirect` (ve glassly.biz kullanılıyorsa onun adresi) eklenmeli |
| `GLASSLY_ADMINS` | boş | Ek geliştirici e-postaları (virgüllü) |
| `GLASSLY_REGISTRATION` | `true` | İlk açılışta kayıt açık mı (sonra geliştirici panelinden değiştirilir) |
| `GLASSLY_SESSION_DAYS` | `90` | Oturum süresi |
| `GLASSLY_PBKDF2_ITER` | `100000` | Yeni şifreler için özet turu; ücretsiz planda CPU sınırına takılırsa düşür |
| `GLASSLY_OPEN_PROXY` | `false` | `true` olursa `/v1` giriş yapmadan da kullanılabilir |
| `GLASSLY_CONFIG_JSON` | yok | `src/config.json` yerine tüm model yapılandırması |

## Yerelde deneme

```bash
npm install
npx wrangler dev
```

## Uç noktalar

- Hesap: `POST /auth/register`, `/auth/login`, `/auth/google`, `/auth/logout`, `/auth/password` · `GET|PATCH|DELETE /auth/me` · `GET|POST /auth/usage`
- Geliştirici: `GET /admin/users`, `DELETE /admin/users/:id`, `GET /admin/stats`, `POST /admin/settings`
- Web: `GET /api/config`, `GET|DELETE /api/chats`, `GET|PATCH|DELETE /api/chats/:id`, `POST /api/chat` (akışlı)
- Bulut: `GET /v1/models`, `POST /v1/chat/completions`, `GET /health`


## Gmail, Drive ve GitHub bağlantıları

Ayarlar → Bağlantılar bölümünden Google (Gmail gönderme, Drive) ve GitHub hesabı bağlanır; yazma işlemleri onay kartıyla yapılır.

- Secret: `GLASSLY_GOOGLE_CLIENT_SECRET` (Google Cloud'daki Web istemcisinin gizli anahtarı). Opsiyonel: `GLASSLY_SECRET_KEY`, `GLASSLY_GITHUB_CLIENT_ID`.
- Google Cloud Web istemcisinde yetkili yönlendirme adresi: `https://ai.glassly.biz/connect/google/callback`
- Kapsamlar: `gmail.send` ve `drive.file`

## TEDEM Okul (OBS) — sohbette ödev ve sınavlar

Öğrenci, uygulamadaki **TEDEM Okul** düğmesinden okul hesabını (TC kimlik no + OBS şifresi) bir kez bağlar. Bağlantı `connections` tablosunda AES-GCM ile şifreli saklanır; oturum düşerse bir kez kendiliğinden yeniden giriş yapılır.

Bağlıyken sohbet, okul panelini salt okuma araçlarıyla kullanır:

| Araç | Ne yapar |
| --- | --- |
| `tedem_homework` | Ödev listesi (ders, başlık, öğretmen, veriliş/teslim tarihi, durum); `ders`, `ogretmen`, `hafta: "bu"` süzgeçleri, `detay: "evet"` ile açıklamalar |
| `tedem_homework_detail` | Bir ödevin açıklaması, konusu, öğretmen yorumu ve ek dosyaları |
| `tedem_exams` | Yaklaşan sınavlar: tarih, ders, öğretmen, saat, süre, konu; `ders` ve `ogretmen` süzgeçleri |
| `tedem_exam_detail` | Bir sınavın konuları, açıklaması, öğretmen notu ve ek dosyaları |
| `tedem_sections` | OBS menüsündeki bölümleri listeler (sınavlar, ders programı, notlar…) |
| `tedem_page` | Menüden gelen bir OBS yolunu okur; yalnızca `/obsapi/`, `/pages/` ve `/require/*.php` yollarına GET izni var |

Böylece "ödevlerimden yapmadıklarımı özetle", "yaklaşan sınavlarım ne zaman" gibi sorular doğrudan yanıtlanır; veri uydurulmaz. Hesap bağlı değilse asistan bunu söyleyip TEDEM Okul bölümünden bağlanmasını ister.

## Cloudflare derleme komutları

- Üretim (main): `npx wrangler deploy`
- Dal önizlemesi: `npx wrangler versions upload` — `npx wrangler preview` kullanılmaz; o komut özel beta ve derleme ortamında anında düşer.
