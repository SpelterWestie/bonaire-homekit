# HomeClimate on your iPhone

HomeClimate is our app for the heating and cooling. It works through Apple Home, so it works at
home and when you're out, for anyone who's a member of our Home.

## Set it up (once)

1. **Join our Home.** You'll get an invitation in the Home app. Open the Home app and accept it.
   You should then see the heating there.
2. **Accept Apple's invitation to App Store Connect.** An email from Apple invites you to join our
   App Store Connect team. Open it, tap the button to accept, and sign in with your Apple Account.
   This only lets Apple send you our app; you won't need App Store Connect again.
3. **Install the app.** Get **TestFlight** from the App Store (Apple's app for test apps). A second
   email invites you to test HomeClimate: open it on your iPhone, tap **View in TestFlight**, then
   **Accept** and **Install**. In TestFlight, turn on **Automatic Updates** for HomeClimate.
4. **Open HomeClimate** and tap **Allow** when it asks to use Apple Home. If you tapped Don't
   Allow, go to Settings › Privacy & Security › HomeKit and turn HomeClimate on. If the app says
   "No Home yet", step 1 isn't done.

## Use it

- **Heating** (the first tab): the big number is the temperature it's aiming for. Tap − or + and
  it sends the change a moment after your last tap. **Off**, **Heat** and **Cool** pick the mode.
  The quick settings follow the mode: **Comfy** 21° heating or 24° cooling, **Eco** 18° or 26°,
  **Boost 1h** (heat now, for an hour) and **Off** (everything). From Off, they cool if it's 23°
  or more inside and heat if it's cooler. **Zones** turn parts of the house on or off; one always
  stays on.
- **Rooms:** the temperature in each room with a HomePod. Tap a room to make the heating aim for it.
- **Schedule:** the heating times, which live in the Home app as automations named
  "Climate · …". **Pause schedule** turns them all off for a holiday or a day at home, and
  **Resume schedule** turns the same ones back on. Only people who can edit the Home can do this.

## If you see

| Message | What it means |
|---|---|
| Heater not responding — retrying | The heater's Wi-Fi box has dropped out. It usually comes back within a few minutes, and the app keeps trying. |
| Can't reach the heating. Check the bridge computer is on. | The computer that links Apple Home to the heater is off or asleep. Tell whoever looks after it. |
| Room readings are out of date. Using the heater's own sensor. | The HomePod readings have stopped. The heating still works, using the sensor on the wall controller. |

## Good to know

- The Home app, Control Centre and Siri still work too: "Hey Siri, set the heating to 21".
- Something wrong? **Settings › Report a problem** makes a short summary, with no passwords or
  addresses, to send by Messages or email. In TestFlight you can also send a screenshot as
  feedback.
- Test versions of an app last 90 days. TestFlight installs each new one for you. If it ever says
  HomeClimate has expired, open TestFlight and install the latest.
