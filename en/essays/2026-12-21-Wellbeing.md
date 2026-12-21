# How Ubuntu's Well-Being Feature Was So Good That I Ended Up Wanting the Windows Version

2026-12-21

## Ubuntu's "Well-being" feature is very well designed

I usually use Ubuntu at home for my hobbies. After trying out the “Wellbeing” feature included in the latest version of Ubuntu (GNOME), I was really impressed with how well it’s designed.

While it may not be flashy, it offers a simple set of features carefully designed with the needs of everyday PC users in mind.

- **Screen Time Tracking and Visualization**: You can view graphs showing your daily and weekly PC usage. The data is stored locally, so you can rest assured.
- **Daily Limit and Grayscale Mode**: When you reach the time limit, you receive a notification and the screen turns black and white. It’s nice because it naturally makes you think, “I should probably wrap this up soon.”
- **Eye Break and Exercise Reminder**: To prevent eye strain from staring at a screen for too long and the health risks of sitting for extended periods, this feature prompts you to take breaks at appropriate intervals.

I really liked the fact that it was designed to let me use my computer comfortably at my own pace, rather than “imposing strict restrictions and constraints.”

## I spend the most time on my "work Windows" PC.

However, I noticed a problem here.

- **Home (Hobbies)**: Ubuntu
- **Work**: Windows

I actually spend more time staring at the screen or getting so absorbed in my work that I forget to take breaks when I'm using Windows for work than when I'm using it for my hobbies.

It’s always in the situations where I want to use the well-being features the most that they’re not available. That realization made me want a similar feature on Windows as well.

## If it doesn't exist, build it: The Windows version of "Wellbeing"

So, I’ve started building my own Windows app inspired by Ubuntu’s Well-being feature.

- **Repository**: [amekusa03/Wellbeing](https://github.com/amekusa03/Wellbeing)
- **Technology Stack**: C# / .NET 10 / Windows Forms

To start with, I'm building the following base as a minimal setup.

- Measuring Active PC Usage Time and Storing Data Locally
- Display of Continuous Usage Time
- Break Reminder and 5-Minute Break Timer

Going forward, we plan to incorporate more of the useful features found in Ubuntu's Well-being section.

1. Weekly Screen Time Charts and History, and Turning Tracking On/Off
2. Setting a daily screen time limit and receiving a notification when it is reached
3. Screen Turns Grayscale When the Limit Is Reached
4. Eye Break Reminders (Eyesight Reminders)
5. Turning Exercise and Break Reminders On or Off, and Customizing Your Break Schedule
6. Sound notifications at the start and end of breaks, and running in the system tray

## Conclusion

I ended up getting ideas for improving my work Windows environment from the Ubuntu system I use for my hobbies.

I want to gradually add features while testing how they work in daily use, so that people can properly rest their eyes and get up to stretch during work breaks.