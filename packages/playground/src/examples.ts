export interface Example {
  name: string;
  code: string;
}

// little programs to poke at, each one shows off something different
export const examples: Example[] = [
  {
    name: 'Hello crab',
    code: `// press the green flag to say hi
print("Hello from Claw!");

repeat (4) {
  sprite.sayFor("Hello!", 0.5);
  sprite.direction += 90;
}

sprite.say("Edit me on the left!");
`
  },
  {
    name: 'Bouncing',
    code: `// the crab bounces around forever, click it to change color
sprite.whenClicked(function() {
  sprite.changeColorEffect(25);
});

sprite.direction = 45;

while (true) {
  sprite.move(6);
  sprite.bounceOnEdge();
}
`
  },
  {
    name: 'Functions',
    code: `// functions can return values, and function* runs without screen refresh
function* factorial(n) {
  var result = 1;

  for (var i = 2; i <= n; i++) {
    result *= i;
  }

  return result;
}

for (var n = 1; n <= 8; n++) {
  print(n + "! = " + factorial(n));
}

sprite.say("Check the console list!");
`
  },
  {
    name: 'Lists',
    code: `// lists come with handy helpers like map, filter and join
list scores = [12, 7, 30, 18, 3];

list doubled = scores.map(function(value) {
  return value * 2;
});

list big = doubled.filter(function(value) {
  return value > 20;
});

print("doubled: " + doubled.join(", "));
print("big ones: " + big.join(", "));

scores.forEach(function(value, index) {
  print("score " + index + " is " + value);
});
`
  },
  {
    name: 'Structs and enums',
    code: `// group values together with structs, name constants with enums
enum Mood {
  Happy = "happy",
  Sleepy = "sleepy"
}

struct Crab {
  name: string,
  legs: number,
  mood: string
}

var pinchy: Crab = { name: "Pinchy", legs: 10, mood: Mood.Happy };

print(pinchy.name + " has " + pinchy.legs + " legs");
sprite.say(pinchy.name + " is " + pinchy.mood);
`
  },
  {
    name: 'Keyboard',
    code: `// use the arrow keys to walk the crab around
project.whenKeyPressed("left arrow", function() {
  sprite.x -= 10;
});

project.whenKeyPressed("right arrow", function() {
  sprite.x += 10;
});

project.whenKeyPressed("up arrow", function() {
  sprite.y += 10;
});

project.whenKeyPressed("down arrow", function() {
  sprite.y -= 10;
});

sprite.goToXY(0, 0);
sprite.say("Use the arrow keys!");
`
  }
];
