# 自宅サーバーなしで Google Home を「ブロードキャスト」で鳴らす 〜ESP32-C3 (esp-matter) × ESP32-S3 の連携アイデア〜

2026-12-06

## 1. CastV2 で鳴らせるようにはなったけれど……

ESP32-S3 で窓とカーテンの開閉タイミングを予測して Google Home に喋らせるシステムを作ったとき、最大のこだわりは「Raspberry Pi も Home Assistant も使わず、ESP32-S3 単体から CastV2（ポート 8009）で直接音声を叩き込む」ことだった。

確かにこれで Google Home から声は鳴った。……のだが、しばらく使ってみると **Google Home（特に画面付きの Nest Hub）側から見たときの「スマートじゃなさ」** が気になってきた。

- **毎回「ポーン♪」というキャスト接続音が鳴り、画面が乗っ取られる**:
  `Default Media Receiver（CC1AD845）` を起動して MP3 を再生するため、時計やフォトフレームを表示していた画面が、真っ黒なメディアプレイヤー画面に切り替わってしまう。
- **聴いていた音楽や動画が止まって戻らない**:
  音楽を流している最中にアナウンスが走ると、既存セッションが強制終了し、発話後に `STOP` を送っても元の音楽には戻ってくれない。
- **ローカル CastV2 では「ブロードキャスト」が使えない**:
  音楽を小さくして割り込み、発話後にすっと元に戻る Google Home 本来の「ブロードキャスト」機能は、Google クラウド側の Google Assistant サーバーが制御しているため、LAN 内の CastV2 プロトコルからは呼び出せない。

---

## 2. Home Assistant を立てるか？ それとも……

Google Home を綺麗にブロードキャストで鳴らす定番の解決策は、**Home Assistant ＋ Google Assistant SDK** を導入することだ。

だが、Home Assistant を使うには常時稼働のサーバー（Raspberry Pi やミニ PC など）が必要になる。
- これまで **ESP32-S3 単体（約 0.2 W / 年間電気代 約 50 円）** で完結していたのに、常時稼働サーバーを増やすと消費電力も管理手間も一気に増える。
- OS やコンテナのアップデート、SD カードの寿命、単一障害点など「お世話するシステム」が増えるのも悩ましい。

**「サーバーを増やさず、ESP32 だけで Google Home 本来のブロードキャストを発火させる方法はないだろうか？」**

そこでふと気づいたのが、すでに同じ部屋で動いていた **もう 1 台のマイコンの存在** だった。

---

## 3. 逆転の発想：既存の ESP32-C3（`esp-matter`）を「Matter 通知ブリッジ」にする

CurtainAnnounce は、外気温や照度、室温データを同一 LAN 内のセンサー親機（`esp32-switchbot.local`）から HTTP で取得している。そして、その親機の **ESP32-C3 はすでに `esp-matter` を動かして Google Home と Matter ペアリング済み** だった。

つまり、わざわざ Google クラウドの重い gRPC API を ESP32-S3 で自前実装しなくても、**Google Nest Hub がすでに Matter ハブとして ESP32-C3 と繋がっている** のだ。

```mermaid
flowchart LR
    S3[ESP32-S3<br>CurtainAnnounce] -->|"1. POST /api/announce<br>{slot: 1..5}"| C3[ESP32-C3<br>esp-matter 親機]
    C3 -->|"2. Matter 仮想スイッチ<br>Endpoint 4..8 を ON→自動OFF"| GH[Google Nest Hub<br>Matter ハブ]
    GH -->|"3. Google Home スクリプト<br>device.state.OnOff → Broadcast"| Speak[自然なブロードキャスト発話]
```

役割分担は驚くほどシンプルだ。

1. **ESP32-S3（CurtainAnnounce）**:
   これまで通り 30 分の傾き予測や季節判定、クールダウン管理、Web ダッシュボードを担当。アナウンスのタイミングになったら、CastV2 の代わりに親機へ `POST http://esp32-switchbot.local/api/announce`（`{"slot": N}`）を投げる。
2. **ESP32-C3（`esp-matter` 親機）**:
   本来のセンサー機能に加え、**Matter の仮想 On/Off スイッチを 5 つ（Endpoint 4〜8）** 生やしておく。`POST /api/announce` を受けたら該当スイッチを ON にし、数秒後に非同期タイマーで自動的に OFF へ戻す。
3. **Google Home 側（スクリプトエディタ YAML）**:
   仮想スイッチの ON をトリガーに、`assistant.command.Broadcast` で日本語のメッセージを読み上げる。

---

## 4. 実装で工夫したポイント

### ① ESP32-C3 のメモリを考慮した「5 スロット集約」
CurtainAnnounce の温熱ロジック（`thermal_logic.h`）には季節ごとの細かなアクションが **8 種類** あるが、`esp-matter` を動かす ESP32-C3 は SRAM の余裕がシビアになりやすい。そこで `matter_notifier.c` 側で意味の近いアクションをまとめ、親機側は **5 スロット（Endpoint 4〜8）** で済むように設計した。

| スロット | 役割 | マッピングする CurtainAnnounce アクション |
| :--- | :--- | :--- |
| `slot 1` | カーテンを開ける | `ANNOUNCE_WINTER_LIGHT_OPEN` / `ANNOUNCE_SUMMER_COOL_OPEN` |
| `slot 2` | カーテンを閉める | `ANNOUNCE_WINTER_COLD_CLOSE` / `ANNOUNCE_SUMMER_HOT_CLOSE` |
| `slot 3` | 窓を開ける | `ANNOUNCE_MIDDAY_VENT_OPEN` / `ANNOUNCE_NIGHT_PURGE_OPEN` |
| `slot 4` | 窓を閉める | `ANNOUNCE_WINTER_WINDOW_CLOSE` / `ANNOUNCE_MORNING_WINDOW_CLOSE` |
| `slot 5` | テスト通知用 | Web ダッシュボードのテスト送信ボタン |

### ② 「一瞬 ON」ではなく数秒キープ＋非同期 OFF
Matter の状態変化が Google Nest Hub を経由して Google Home のオートメーションに伝播するまでには少しタイムラグがある。1 秒未満で OFF に戻すと取りこぼす恐れがあるため、親機側では HTTP レスポンスを即座に返したうえで、非同期タイマー（数秒後）で OFF に戻す設計にした。

### ③ `CONFIG_USE_MATTER_BRIDGE` でいつでも切り替え可能に
いきなり従来の CastV2 実装を消してしまうのではなく、`app_config.h` に `CONFIG_USE_MATTER_BRIDGE` フラグを用意した。`1` にすれば Matter 親機経由、`0` に戻せば従来の CastV2 直接再生にすぐ切り替えられるので、Google Home 側のルール調整中も切り分けしやすい。

### ④ Google Home 側はスクリプトエディタの YAML で一括管理
PC ブラウザから Google Home のスクリプトエディタ（`home.google.com/automations`）を開けば、5 スロット分の「スイッチ ON → ブロードキャスト」を 1 つの YAML として綺麗に書ける。

```yaml
metadata:
  name: カーテン・窓お知らせブロードキャスト
  description: ESP32-C3 Matter 仮想スイッチ(slot 1〜5)のONでGoogle Homeへ通知

automations:
  - starters:
      - type: device.state.OnOff
        device: <仮想スイッチ1の名前 - 部屋名>
        state: on
        is: true
    actions:
      - type: assistant.command.Broadcast
        message: 日差しが入るか、外が涼しくなりました。カーテンを開けましょう。
```

`devices:` を省略すれば家中の Google Home へ、指定すれば特定の部屋のスピーカーだけに流せるのも嬉しいところだ。

---

## 5. まとめ：サーバーレスのまま「本来のスマートさ」を手に入れる

- **Home Assistant サーバー不要（追加電気代・保守コストゼロ）**
- **すでに家にある ESP32-C3（`esp-matter`）を通知ブリッジとして再利用**
- **ESP32-S3 の温熱予測ロジックや履歴・Web ダッシュボードはそのまま活かせる**
- **Google Home 側は本来の「ブロードキャスト」として自然に割り込み・復帰する**

ESP32 単体ではローカルから叩けなかった Google Home のブロードキャスト機能を、「すでに Matter で繋がっている別ノードに仮想スイッチを生やして HTTP で押してもらう」だけで実現できるのは、ちょっとした発想の転換だがかなり汎用性が高いパターンだと思う。

他の自作 ESP32 ガジェットからの通知も、同じ `POST /api/announce` に相乗りさせれば、家中のマイコン工作がすべて Google Home からスマートに喋りだすようになる。

