---
title: Globals
slug: /language/globals
---

Globals are functions and properties you can use in any Claw script without importing anything.

```claw
print("Hello world");
sprite.x = 100;
sprite.say(math.random(1, 10));
```

## General

| Function | What it does |
| --- | --- |
| `print(value)` | Adds a value to the console list. |
| `wait(seconds)` | Pauses this script for a number of seconds. |
| `waitUntil(condition)` | Pauses this script until the condition is true. |

## Math

| Function | What it does |
| --- | --- |
| `math.random(from, to)` | Returns a random number between the two values, including both ends. Whole number bounds give a whole number result. |
| `math.round(number)` | Returns the nearest whole number. |
| `math.abs(number)`, `math.floor(number)`, `math.ceil(number)`, `math.sqrt(number)` | Return the absolute value, round down, round up, or return the square root. |
| `math.sin(number)`, `math.cos(number)`, `math.tan(number)`, `math.asin(number)`, `math.acos(number)`, `math.atan(number)` | Trigonometric functions. Angles use degrees. |
| `math.ln(number)`, `math.log10(number)`, `math.exp(number)`, `math.pow10(number)` | Return the natural logarithm, base-10 logarithm, e to the given power, or 10 to the given power. |

## Text

| Function | What it does |
| --- | --- |
| `text.letterAt(value, index)` | Returns the letter at an index, starting at 1. |
| `text.length(value)` | Returns the number of letters in the text. |
| `text.contains(value, search)` | Returns whether the text contains `search`, ignoring case. |

## Project

### Control and backdrops

| Function | What it does |
| --- | --- |
| `project.stopAll()` | Stops the whole project. |
| `project.createClone(name)` | Creates a clone of the named sprite. Use `"_myself_"` for the current sprite. |
| `project.switchBackdrop(backdrop)` | Switches to a backdrop by name or number. |
| `project.switchBackdropAndWait(backdrop)` | Switches backdrops and waits for scripts started by that switch to finish. |
| `project.nextBackdrop()` | Switches to the next backdrop. |
| `project.backdropNumber()`, `project.backdropName()` | Return the backdrop's number or name. |
| `project.stopAllSounds()` | Stops all sounds. |

### Events

| Function | What it does |
| --- | --- |
| `project.whenKeyPressed(key, callback)` | Runs when the key is pressed. |
| `project.whenBackdropSwitches(name, callback)` | Runs when the backdrop switches to this name. |
| `project.whenLoudnessExceeds(value, callback)`, `project.whenTimerExceeds(value, callback)` | Run when loudness or the timer goes above the value. |
| `project.whenBroadcastReceived(message, callback)` | Runs when the broadcast is received. |
| `project.broadcast(message)` | Sends a broadcast. |
| `project.broadcastAndWait(message)` | Sends a broadcast and waits for its receiving scripts to finish. |

### Sensing

| Function | What it does |
| --- | --- |
| `project.isKeyPressed(key)` | Returns whether the key is pressed. Uses the same key names as `project.whenKeyPressed`. |
| `project.mouse.isDown()` | Returns whether the mouse button is pressed. |
| `project.isLoud()` | Returns whether the microphone detects a loud sound. |
| `project.resetTimer()` | Sets the timer back to 0. |
| `project.propertyOf(property, target)` | Returns a property or variable from another sprite or the stage. Use `"_stage_"` for the stage. |
| `project.currentYear()`, `project.currentMonth()`, `project.currentDayOfMonth()`, `project.currentDayOfWeek()`, `project.currentHour()`, `project.currentMinute()`, `project.currentSecond()` | Return part of the current date or time. Months start at 1, and day of the week starts at 1 for Sunday. |

| Property | What it is |
| --- | --- |
| `project.answer` | The most recent answer to `sprite.askAndWait`. |
| `project.mouse.x` | The mouse's x position. |
| `project.mouse.y` | The mouse's y position. |
| `project.loudness` | The microphone's loudness, from 0 to 100. |
| `project.timer` | Seconds since the timer was reset. |
| `project.daysSince2000` | Days since January 1, 2000, including part of a day. |
| `project.username` | The current user's Scratch username. |

## Sprite

These functions and properties act on the sprite running the script.

### Motion

| Function | What it does |
| --- | --- |
| `sprite.move(steps)` | Moves forward by a number of steps. |
| `sprite.goTo(target)` | Goes to a named sprite, `"_mouse_"`, or `"_random_"`. |
| `sprite.goToXY(x, y)` | Goes to the given position. |
| `sprite.glideTo(seconds, target)` | Glides to a named sprite, `"_mouse_"`, or `"_random_"`. |
| `sprite.glideToXY(seconds, x, y)` | Glides to the given position. |
| `sprite.pointTowards(target)` | Points towards a named sprite or `"_mouse_"`. |
| `sprite.bounceOnEdge()` | Bounces if touching the edge. |
| `sprite.setRotationStyle(style)` | Sets rotation to `"all around"`, `"left-right"`, or `"don't rotate"`. Write the string directly in the call. |

| Property | What it is |
| --- | --- |
| `sprite.x` | The sprite's x position. |
| `sprite.y` | The sprite's y position. |
| `sprite.direction` | The direction in degrees. 90 points right, 0 points up. |

### Looks

| Function | What it does |
| --- | --- |
| `sprite.say(message)` | Shows a speech bubble. |
| `sprite.sayFor(message, seconds)` | Shows a speech bubble for a number of seconds. |
| `sprite.think(message)` | Shows a thought bubble. |
| `sprite.thinkFor(message, seconds)` | Shows a thought bubble for a number of seconds. |
| `sprite.switchCostume(costume)` | Switches to an imported costume, a costume name, or a costume number. |
| `sprite.nextCostume()` | Switches to the next costume. |
| `sprite.changeColorEffect(amount)`, `sprite.setColorEffect(value)` | Change the color effect by an amount or set it to a value. |
| `sprite.clearGraphicEffects()` | Clears all graphic effects. |
| `sprite.show()` | Shows the sprite. |
| `sprite.hide()` | Hides the sprite. |
| `sprite.goToFront()`, `sprite.goToBack()` | Go to the front or back layer. |
| `sprite.moveLayersForward(count)`, `sprite.moveLayersBackward(count)` | Move forward or backward by a number of layers. |
| `sprite.costumeNumber()`, `sprite.costumeName()` | Return the costume's number or name. |

Replace `Color` in the effect function names with `Fisheye`, `Whirl`, `Pixelate`, `Mosaic`, `Brightness`, or `Ghost` to use another effect.

| Property | What it is |
| --- | --- |
| `sprite.size` | The sprite's size as a percentage. |

### Sound

| Function | What it does |
| --- | --- |
| `sprite.startSound(sound)` | Starts an imported sound, a sound name, or a sound number. |
| `sprite.playSoundUntilDone(sound)` | Plays the sound and waits for it to finish. |
| `sprite.changePitch(amount)`, `sprite.changePan(amount)` | Change pitch or pan by an amount. |
| `sprite.setPitch(value)`, `sprite.setPan(value)` | Set pitch or pan. |
| `sprite.clearSoundEffects()` | Clears all sound effects. |

| Property | What it is |
| --- | --- |
| `sprite.volume` | The volume as a percentage, from 0 to 100. |

### Sensing

| Function | What it does |
| --- | --- |
| `sprite.touching(target)` | Returns whether the sprite touches a named sprite, `"_mouse_"`, or `"_edge_"`. |
| `sprite.touchingColor(color)` | Returns whether the sprite touches a color. Use a hex color string, like `"#ff0000"`. |
| `sprite.colorTouchingColor(color, otherColor)` | Returns whether a color on the sprite touches another color. |
| `sprite.distanceTo(target)` | Returns the distance to a named sprite or `"_mouse_"`. |
| `sprite.enableDragging()`, `sprite.disableDragging()` | Make the sprite draggable or not draggable. |
| `sprite.askAndWait(question)` | Asks a question and waits for an answer, available as `project.answer`. |

### Events and clones


| Function | What it does |
| --- | --- |
| `sprite.whenClicked(callback)` | Runs when the sprite is clicked. |
| `sprite.whenTouching(target, callback)` | Runs when the sprite starts touching the target. Uses the same targets as `sprite.touching`. |
| `sprite.whenCloned(callback)` | Runs when this sprite starts as a clone. |
| `sprite.createClone()` | Creates a clone of this sprite. |
| `sprite.deleteClone()` | Deletes this clone. |
| `sprite.stopOtherScripts()` | Stops the other scripts running on this sprite. |

## Thread

| Function | What it does |
| --- | --- |
| `thread.stop()` | Stops only the current script. |

## Variables

Pass the variable's name as a string, like `variables.show("score")`.

| Function | What it does |
| --- | --- |
| `variables.show(name)` | Shows the variable on the stage. |
| `variables.hide(name)` | Hides the variable on the stage. |

## Lists

Use methods and properties on the list itself, like `scores.push(10)`. List indexes start at 0.

| API | What it does |
| --- | --- |
| `scores.contents` | Returns the list's contents as text. |
| `scores.push(value)` | Adds an item to the end. |
| `scores.remove(index)` | Deletes the item at the index. |
| `scores.clear()` | Deletes every item. |
| `scores.insert(index, value)` | Inserts an item at the index. |
| `scores[index] = value` | Replaces the item at the index. |
| `scores[index]` | Returns the item at the index. |
| `scores.indexOf(value)` | Returns the first matching index, or -1 if the item isn't found. |
| `scores.length` | Returns the number of items. Assign to it to resize the list. |
| `scores.includes(value)` | Returns whether the list contains the value. |
| `scores.show()` | Shows the list on the stage. |
| `scores.hide()` | Hides the list on the stage. |
