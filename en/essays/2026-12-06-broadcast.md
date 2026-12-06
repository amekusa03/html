# How to Play Audio on Google Home via “Broadcast” Without a Home Server — An Idea for Integrating the ESP32-C3 (esp-matter) and ESP32-S3 —

2026-12-06

## 1. I've managed to get it to play on CastV2, but...

When I built a system using the ESP32-S3 to predict when to open and close windows and curtains and have Google Home announce it, my top priority was to “send the audio directly via CastV2 (port 8009) from the ESP32-S3 alone, without using either a Raspberry Pi or Home Assistant.”

Sure enough, Google Home did make a sound. …But after using it for a while, I started to notice **how “unsmart” it seemed from the perspective of Google Home (especially the Nest Hub with a screen)**.

- **Every time, a "ping♪" sound signals that the cast has connected, and the screen is taken over**:
  When I launch `Default Media Receiver（CC1AD845）` to play an MP3, the screen—which had been displaying a clock or a photo frame—switches to a completely black media player screen.
- **The music or video I was listening to or watching stopped and won't resume**:
  If an announcement plays while music is playing, the current session is force-terminated, and even if you send `STOP` after the announcement ends, the music does not resume from where it left off.
- **"Broadcast" is not available in Local CastV2**:
  Google Home's native "Broadcast" feature—which lowers the music volume to interrupt playback and then smoothly returns to the original volume after the user speaks—is controlled by the Google Assistant servers on Google Cloud, so it cannot be triggered via the Cast V2 protocol within the LAN.

---

## 2. Should I set up Home Assistant? Or maybe…

The standard solution for getting Google Home to play audio clearly via broadcast is to set up **Home Assistant + the Google Assistant SDK**.

However, using Home Assistant requires a server that runs 24/7 (such as a Raspberry Pi or a mini PC).
- Until now, everything was handled by a single **ESP32-S3 (approx. 0.2 W / annual electricity cost of approx. 50 yen)**, but adding more servers that run 24/7 causes both power consumption and management overhead to skyrocket.
- It’s also a headache that the number of “systems to maintain”—such as OS and container updates, SD card lifespan, and single points of failure—is increasing.

**"Is there a way to trigger Google Home's native broadcasts using only the ESP32, without adding a server?"**

That's when I suddenly realized there was **another microcomputer** already running in the same room.

---

## 3. Thinking Outside the Box: Turning an Existing ESP32-C3 (`esp-matter`) into a “Matter Notification Bridge”

CurtainAnnounce retrieves outdoor temperature, ambient light, and indoor temperature data via HTTP from the sensor parent unit (`esp32-switchbot.local`) on the same LAN. Furthermore, the **ESP32-C3 in that parent unit was already running `esp-matter` and had been paired with Google Home via Matter**.

In other words, there’s no need to go to the trouble of implementing Google Cloud’s heavy gRPC API on the ESP32-S3 yourself, because **the Google Nest Hub is already connected to the ESP32-C3 as a Matter hub**.

```mermaid
flowchart LR
    S3[ESP32-S3<br>CurtainAnnounce] -->|"1. POST /api/announce<br>{slot: 1..5}"| C3[ESP32-C3<br>esp-matter 親機]
    C3 -->|"2. Matter 仮想スイッチ<br>Endpoint 4..8 を ON→自動OFF"| GH[Google Nest Hub<br>Matter ハブ]
    GH -->|"3. Google Home スクリプト<br>device.state.OnOff → Broadcast"| Speak[自然なブロードキャスト発話]
```

The division of roles is surprisingly simple.

1. **ESP32-S3（CurtainAnnounce）**:
   As before, I’ll be in charge of 30-minute tilt predictions, seasonal determinations, cool-down management, and the web dashboard. When it’s time for an announcement, I’ll send `POST http://esp32-switchbot.local/api/announce` (`{"slot": N}`) to the parent unit instead of CastV2.
2. **ESP32-C3 (`esp-matter` Parent Unit)**:
   In addition to the sensor's original functionality, it provides **five Matter virtual on/off switches (Endpoints 4–8)**. When it receives a `POST /api/announce` signal, it turns the corresponding switch ON, and a few seconds later, it automatically turns it back OFF using an asynchronous timer.
3. **Google Home Side (Script Editor YAML)**:
   When the virtual switch is turned on, `assistant.command.Broadcast` reads the Japanese message aloud.

---

## 4. Key Considerations in the Implementation

### ① “5-Slot Consolidation” Taking into Account the ESP32-C3’s Memory
The heating logic for CurtainAnnounce (`thermal_logic.h`) includes **8 types** of detailed seasonal actions, but the ESP32-C3 running `esp-matter` tends to run low on SRAM. Therefore, on the `matter_notifier.c` side, we grouped actions with similar meanings together and designed the system so that the parent unit requires only **5 slots (Endpoints 4–8)**.

| Slot | Role | CurtainAnnounce action to map |
| :--- | :--- | :--- |
| `slot 1` | Open the curtains | `ANNOUNCE_WINTER_LIGHT_OPEN` / `ANNOUNCE_SUMMER_COOL_OPEN` |
| `slot 2` | Close the curtain | `ANNOUNCE_WINTER_COLD_CLOSE` / `ANNOUNCE_SUMMER_HOT_CLOSE` |
| `slot 3` | Open the window | `ANNOUNCE_MIDDAY_VENT_OPEN` / `ANNOUNCE_NIGHT_PURGE_OPEN` |
| `slot 4` | Close the window | `ANNOUNCE_WINTER_WINDOW_CLOSE` / `ANNOUNCE_MORNING_WINDOW_CLOSE` |
| `slot 5` | For test notifications | Test Send button on the web dashboard |

### ② Not just a “brief ON,” but holding it for a few seconds + asynchronous OFF
There is a slight delay before changes in Matter’s state are propagated to Google Home automations via the Google Nest Hub. Since there is a risk of missing the change if the device is switched back to OFF in less than one second, the parent device is designed to return an HTTP response immediately and then switch back to OFF using an asynchronous timer (a few seconds later).

### ③ You can switch between them at any time using `CONFIG_USE_MATTER_BRIDGE`
Rather than immediately removing the existing CastV2 implementation, I added the `CONFIG_USE_MATTER_BRIDGE` flag to `app_config.h`. Setting it to `1` routes playback through the Matter hub, while reverting to `0` immediately switches back to the traditional Cast V2 direct playback, making it easy to isolate issues while adjusting the rules on the Google Home side.

### ④ Manage everything on the Google Home side using YAML in the Script Editor
If you open the Google Home Script Editor (`home.google.com/automations`) from a PC browser, you can neatly write the "Switch ON → Broadcast" commands for all five slots as a single YAML file.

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

It's also nice that if you omit `devices:`, the audio plays on all the Google Home devices in your home, but if you specify it, you can limit playback to speakers in a specific room.

---

## 5. Summary: Achieving “True Smartness” While Staying Serverless

- **No Home Assistant server required (zero additional electricity or maintenance costs)**
- **Reusing the ESP32-C3 (`esp-matter`) I Already Have at Home as a Notification Bridge**
- **The ESP32-S3's temperature prediction logic, history data, and web dashboard can be used as-is**
- **On the Google Home side, it naturally interrupts and resumes as part of the standard "broadcast" process.**

The fact that you can enable the Google Home broadcast feature—which couldn’t be triggered locally using just the ESP32 on its own—simply by “creating a virtual switch on another node already connected via Matter and having it trigger the request via HTTP” is a small shift in thinking, but I think it’s a highly versatile approach.

If you route notifications from your other DIY ESP32 gadgets through the same `POST /api/announce`, all your DIY microcontroller projects around the house will start speaking smartly through Google Home.

