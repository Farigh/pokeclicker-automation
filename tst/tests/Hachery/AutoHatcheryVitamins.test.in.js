import "tst/utils/tests.utils.js";

// Import pokéclicker App
import "tst/imports/Pokeclicker.import.js";

// Import current lib stubs
import "tst/stubs/localStorage.stub.js";

// Import current lib elements
import "tst/imports/AutomationUtils.import.js";
import "src/lib/Hatchery.js";
import "src/lib/Notifications.js";

import "tst/utils/PokemonLoader.utils.js";
import "tst/utils/legacyBestVitamins.js";

/************************\
|***    TEST-SETUP    ***|
\************************/

// Stub the Automation class to the bare minimum
class Automation
{
    static Hatchery = AutomationHatchery;
    static Utils = AutomationUtils;
    static Notifications = AutomationNotifications;
}

const NotificationConstants = { NotificationOption: { warning: "warning", primary: "primary" } };
const Notifier = { notify: jest.fn() };

// Load the needed pokemons
PokemonLoader.loadEggsPokemons();
PokemonLoader.loadFossilsPokemons();

// Vitamin amounts are always ordered as Protein, Calcium and Carbos
const vitaminNames = ["Protein", "Calcium", "Carbos"];
const noVitamins = [0, 0, 0];
const pikachuVitamins = [14, 0, 11]; // Unova

/**************************\
|***    TEST-HELPERS    ***|
\**************************/

function setVitaminSettings(apply, keep)
{
    Automation.Utils.LocalStorage.setValue(Automation.Hatchery.Settings.ApplyVitamins, apply);
    Automation.Utils.LocalStorage.setValue(Automation.Hatchery.Settings.KeepVitaminsOnHatcheryCycle, keep);
}

function setVitaminInventory(amounts)
{
    for (const [index, name] of vitaminNames.entries())
    {
        player.__itemListCount[name] = amounts[index];
    }
}

function getVitaminInventory()
{
    return vitaminNames.map(name => player.itemList[name]());
}

function getPokemonVitamins(pokemon)
{
    return pokemon.vitaminsUsed.map(read => read());
}

function addPokemonToParty(name, initial = noVitamins)
{
    const data = pokemonMap[name];
    App.game.party.gainPokemonById(data.id);
    const pokemon = App.game.party.getPokemon(data.id);
    pokemon.level = 100;
    pokemon.eggCycles = data.eggCycles;
    pokemon.breeding = false;
    const amounts = [...initial];
    pokemon.vitaminsUsed = amounts.map((_, i) => () => amounts[i]);

    // The setter receives an absolute amount. Reductions refund the difference.
    pokemon.setVitaminAmount = jest.fn((type, amount) =>
    {
        expect(pokemon.breeding).toBe(false);
        expect(Number.isInteger(amount)).toBe(true);
        expect(amount).toBeGreaterThanOrEqual(0);
        player.loseItem(vitaminNames[type], amount - amounts[type]);
        amounts[type] = amount;
        expect(player.itemList[vitaminNames[type]]()).toBeGreaterThanOrEqual(0);
        const limit = Math.min(40, (player.highestRegion() + 1) * 5);
        expect(amounts.reduce((sum, n) => sum + n, 0)).toBeLessThanOrEqual(limit);
    });

    return pokemon;
}

function getTotalVitamins()
{
    return getVitaminInventory().map((count, i) => App.game.party.caughtPokemon.reduce(
        (sum, pokemon) => sum + (pokemon.vitaminsUsed?.[i]() ?? 0), count));
}

// Control candidate order independently of the sorting tests. Only the supplied
// candidates may enter, so a newly hatched Pokémon cannot immediately re-enter.
function simulateHatcheryLoop(...candidates)
{
    const vitaminsBefore = getTotalVitamins();
    jest.spyOn(Automation.Hatchery, "__internal__getSortedPokemonToBreed").mockReturnValue(candidates);

    Automation.Hatchery.__internal__hatcheryLoop();

    // Vitamins may move between the party and the inventory during the loop
    expect(getTotalVitamins()).toEqual(vitaminsBefore);
}

function completeEggSteps(index = 0)
{
    const egg = App.game.breeding.eggList[index]();
    expect(egg.isNone()).toBe(false);
    egg.__steps = egg.totalSteps;
}

// Calculate the breeding efficiency independently of the hatchery optimizer
function calculateBreedingEfficiency(attack, cycles, protein, calcium, carbos)
{
    const bonus = attack * (25 + calcium) / 100 + protein;
    const steps = (cycles + (protein + calcium) / 2) * 40;
    const adjusted = steps <= 300 ? steps : Math.round(300 * (steps / 300) ** (1 - carbos / 70));
    return bonus * 40 / adjusted;
}

// Try every legal distribution, including those leaving some capacity unused
function getMaximumBreedingEfficiency(attack, cycles, limit, maxProtein, maxCalcium, maxCarbos)
{
    let maximum = 0;
    for (let protein = 0; protein <= Math.min(limit, maxProtein); protein++)
    {
        for (let calcium = 0; calcium <= Math.min(limit - protein, maxCalcium); calcium++)
        {
            for (let carbos = 0; carbos <= Math.min(limit - protein - calcium, maxCarbos); carbos++)
            {
                maximum = Math.max(maximum, calculateBreedingEfficiency(attack, cycles, protein, calcium, carbos));
            }
        }
    }

    return maximum;
}

/************************\
|***    TEST-SUITE    ***|
\************************/

// Prepare the player's vitamin inventory
beforeAll(() =>
    {
        for (const name of vitaminNames)
        {
            player.itemList[name] = () => player.__itemListCount[name];
        }
    });

afterEach(() =>
    {
        jest.restoreAllMocks();
    });

describe(`${AutomationTestUtils.categoryPrefix}Hatchery vitamin cycle`, () =>
{
    beforeEach(() =>
        {
            jest.clearAllMocks();
            jest.spyOn(Automation.Notifications, "sendWarningNotif");
            Automation.Hatchery.__internal__vitaminRequirements = null;
            Automation.Hatchery.__internal__nextVitaminWarning = 0;
            jest.spyOn(Date, "now").mockReturnValue(0);
            App.game.party.__reset();
            App.game.breeding.__initEggList();

            // Restore the inventory and settings
            player.__highestRegion = GameConstants.Region.unova;
            setVitaminInventory(pikachuVitamins);
            setVitaminSettings(true, false);

            jest.spyOn(Automation.Hatchery, "__internal__getBestVitamins");
        });

    test("Apply before breeding, keep until completion and refund after hatching", () =>
    {
        const pokemon = addPokemonToParty("Pikachu");

        simulateHatcheryLoop(pokemon);

        expect(Automation.Hatchery.__internal__getBestVitamins).toHaveBeenCalledWith(pokemon);
        expect(pokemon.breeding).toBe(true);
        expect(getPokemonVitamins(pokemon)).toEqual(pikachuVitamins);
        expect(getVitaminInventory()).toEqual(noVitamins);

        // Leave one step before hatching
        const egg = App.game.breeding.__eggList[0];
        expect(egg.isNone()).toBe(false);
        egg.__steps = egg.totalSteps - 1;

        simulateHatcheryLoop();

        expect(getPokemonVitamins(pokemon)).toEqual(pikachuVitamins);
        expect(pokemon.setVitaminAmount).toHaveBeenCalledTimes(2);

        completeEggSteps();

        simulateHatcheryLoop();

        expect(pokemon.breeding).toBe(false);
        expect(getPokemonVitamins(pokemon)).toEqual(noVitamins);
        expect(getVitaminInventory()).toEqual(pikachuVitamins);
        expect(Automation.Notifications.sendWarningNotif).not.toHaveBeenCalled();
    });

    test("Leave vitamins untouched when the No Vitamins challenge is active", () =>
    {
        jest.spyOn(App.game.challenges.list.disableVitamins, "active").mockReturnValue(true);
        const pokemon = addPokemonToParty("Pikachu", [1, 0, 0]);

        simulateHatcheryLoop(pokemon);
        expect(pokemon.breeding).toBe(true);
        completeEggSteps();
        simulateHatcheryLoop();

        expect(pokemon.breeding).toBe(false);
        expect(pokemon.setVitaminAmount).not.toHaveBeenCalled();
        expect(getVitaminInventory()).toEqual(pikachuVitamins);
        expect(Automation.Notifications.sendWarningNotif).not.toHaveBeenCalled();
    });

    test("Missing settings leave existing vitamins untouched", () =>
    {
        Automation.Utils.LocalStorage.unsetValue(Automation.Hatchery.Settings.ApplyVitamins);
        Automation.Utils.LocalStorage.unsetValue(Automation.Hatchery.Settings.KeepVitaminsOnHatcheryCycle);
        const pokemon = addPokemonToParty("Pikachu", [1, 0, 0]);

        simulateHatcheryLoop(pokemon);
        completeEggSteps();

        simulateHatcheryLoop();

        expect(pokemon.setVitaminAmount).not.toHaveBeenCalled();
        expect(Automation.Notifications.sendWarningNotif).not.toHaveBeenCalled();
    });

    test.each([false, true])("Disabled automation leaves vitamins alone with keep=%s", (keep) =>
    {
        setVitaminSettings(false, keep);
        const pokemon = addPokemonToParty("Pikachu", [1, 2, 3]);

        simulateHatcheryLoop(pokemon);
        completeEggSteps();

        simulateHatcheryLoop();

        expect(pokemon.setVitaminAmount).not.toHaveBeenCalled();
        expect(Automation.Notifications.sendWarningNotif).not.toHaveBeenCalled();
    });

    test("Keep mode still optimizes an empty Pokémon and retains vitamins after hatching", () =>
    {
        setVitaminSettings(true, true);
        const pokemon = addPokemonToParty("Pikachu");

        simulateHatcheryLoop(pokemon);

        expect(getPokemonVitamins(pokemon)).toEqual(pikachuVitamins);
        completeEggSteps();

        simulateHatcheryLoop();

        expect(getPokemonVitamins(pokemon)).toEqual(pikachuVitamins);
        expect(getVitaminInventory()).toEqual(noVitamins);
        expect(Automation.Notifications.sendWarningNotif).not.toHaveBeenCalled();
    });

    test.each([
        [[1, 0, 0], pikachuVitamins],
        [[0, 2, 1], pikachuVitamins],
        [[15, 10, 0], pikachuVitamins],
        [pikachuVitamins, noVitamins],
        [[0, 0, 1], noVitamins]
    ])("Keep custom distribution %j with stock %j", (initial, available) =>
    {
        setVitaminSettings(true, true);
        setVitaminInventory(available);
        const pokemon = addPokemonToParty("Pikachu", initial);

        simulateHatcheryLoop(pokemon);

        expect(pokemon.breeding).toBe(true);
        expect(getPokemonVitamins(pokemon)).toEqual(initial);
        completeEggSteps();

        simulateHatcheryLoop();

        expect(pokemon.setVitaminAmount).not.toHaveBeenCalled();
        expect(getVitaminInventory()).toEqual(available);
        expect(Automation.Notifications.sendWarningNotif).not.toHaveBeenCalled();
    });

    test("Skip all writes when the distribution is already optimal", () =>
    {
        const pokemon = addPokemonToParty("Pikachu", pikachuVitamins);

        simulateHatcheryLoop(pokemon);

        expect(pokemon.setVitaminAmount).not.toHaveBeenCalled();
    });

    test("Release surplus Calcium before increasing Protein at the limit", () =>
    {
        const pokemon = addPokemonToParty("Pikachu", [5, 9, 11]);

        simulateHatcheryLoop(pokemon);

        expect(pokemon.setVitaminAmount.mock.calls).toEqual([
            [GameConstants.VitaminType.Calcium, 0],
            [GameConstants.VitaminType.Protein, 14]
        ]);
        expect(getPokemonVitamins(pokemon)).toEqual(pikachuVitamins);
    });

    test("Count recoverable vitamins towards the target and refund surplus", () =>
    {
        setVitaminInventory([9, 0, 11]);
        const pokemon = addPokemonToParty("Pikachu", [5, 8, 0]);

        simulateHatcheryLoop(pokemon);

        expect(getPokemonVitamins(pokemon)).toEqual(pikachuVitamins);
        expect(getVitaminInventory()).toEqual([0, 8, 0]);
        expect(Automation.Notifications.sendWarningNotif).not.toHaveBeenCalled();
    });

    test.each([
        [[13, 0, 11], "98.9", "13 Protein, 11 Carbos", "1 Protein"],
        [[14, 0, 10], "98.8", "14 Protein, 10 Carbos", "1 Carbos"]
    ])("Apply the best available vitamins with stock %j", (available, percentage, used, missing) =>
    {
        setVitaminInventory(available);
        const pokemon = addPokemonToParty("Pikachu");

        simulateHatcheryLoop(pokemon);

        expect(pokemon.breeding).toBe(true);
        expect(getPokemonVitamins(pokemon)).toEqual(available);
        expect(getVitaminInventory()).toEqual(noVitamins);
        expect(Automation.Notifications.sendWarningNotif).toHaveBeenCalledTimes(1);
        expect(Automation.Notifications.sendWarningNotif).toHaveBeenCalledWith(
            `Not enough vitamins in stock.\nBest available breeding efficiency\n\n`
            + `Pikachu: ${percentage}% of optimal.\nUsed: ${used}.\nMissing: ${missing}.\n\n`
            + `Total missing: ${missing}.`,
            "Hatchery", "Vitamins");

        completeEggSteps();
        simulateHatcheryLoop();
        expect(getPokemonVitamins(pokemon)).toEqual(noVitamins);
        expect(getVitaminInventory()).toEqual(available);
    });

    test("Compensate for scarce Carbos with extra Protein and report only the deficit", () =>
    {
        player.__highestRegion = GameConstants.Region.galar;
        setVitaminInventory([40, 40, 15]);
        const pokemon = addPokemonToParty("Bulbasaur");
        pokemon.baseAttack = 53; // VitaminTracker example

        simulateHatcheryLoop(pokemon);

        expect(getPokemonVitamins(pokemon)).toEqual([25, 0, 15]);
        expect(getVitaminInventory()).toEqual([15, 40, 0]);
        expect(Automation.Notifications.sendWarningNotif).toHaveBeenCalledWith(
            "Not enough vitamins in stock.\nBest available breeding efficiency\n\n"
            + "Bulbasaur: 97.7% of optimal.\nUsed: 25 Protein, 15 Carbos.\nMissing: 6 Carbos.\n\n"
            + "Total missing: 6 Carbos.",
            "Hatchery", "Vitamins");
    });

    test("Use Protein when Calcium is scarce and count recoverable doses", () =>
    {
        setVitaminInventory([4, 0, 20]);
        const pokemon = addPokemonToParty("Pikachu", [0, 2, 0]);
        pokemon.baseAttack = 150;
        pokemon.eggCycles = 40;

        simulateHatcheryLoop(pokemon);

        expect(getPokemonVitamins(pokemon)).toEqual([3, 2, 20]);
        expect(getVitaminInventory()).toEqual([1, 0, 0]);
        expect(Automation.Notifications.sendWarningNotif).toHaveBeenCalledWith(
            expect.stringContaining("96.7% of optimal.\nUsed: 3 Protein, 2 Calcium, 20 Carbos.\nMissing: 3 Calcium."), "Hatchery", "Vitamins");
    });

    test("Do not round a near-optimal fallback up to 100 percent", () =>
    {
        setVitaminInventory([40, 40, 0]);
        const pokemon = addPokemonToParty("Pikachu");
        pokemon.baseAttack = 1;
        pokemon.eggCycles = 5;

        simulateHatcheryLoop(pokemon);

        expect(getPokemonVitamins(pokemon)).toEqual([25, 0, 0]);
        expect(Automation.Notifications.sendWarningNotif).toHaveBeenCalledWith(
            expect.stringContaining(">99.9% of optimal."), "Hatchery", "Vitamins");
    });

    test("Report actual efficiency without claiming to apply vitamins when stock is empty", () =>
    {
        setVitaminInventory(noVitamins);
        const pokemon = addPokemonToParty("Pikachu");
        simulateHatcheryLoop(pokemon);

        expect(pokemon.setVitaminAmount).not.toHaveBeenCalled();
        expect(Automation.Notifications.sendWarningNotif).toHaveBeenCalledWith(
            "Not enough vitamins in stock.\nBest available breeding efficiency\n\n"
            + "Pikachu: 74.1% of optimal.\nUsed: no vitamins.\nMissing: 14 Protein, 11 Carbos.\n\n"
            + "Total missing: 14 Protein, 11 Carbos.",
            "Hatchery", "Vitamins");
    });

    test("Combine simultaneous shortages and count shared inventory only once", () =>
    {
        setVitaminInventory([3, 5, 5]);
        const first = addPokemonToParty("Pikachu", [2, 0, 0]);
        const second = addPokemonToParty("Charmander", [1, 0, 0]);

        simulateHatcheryLoop(first, second);

        expect(getPokemonVitamins(first)).toEqual([5, 0, 5]);
        expect(getPokemonVitamins(second)).toEqual([1, 5, 0]);
        expect(getVitaminInventory()).toEqual(noVitamins);
        expect(Automation.Notifications.sendWarningNotif).toHaveBeenCalledTimes(1);
        expect(Automation.Notifications.sendWarningNotif).toHaveBeenCalledWith(
            "Not enough vitamins in stock.\nBest available breeding efficiency\n\n"
            + "Pikachu: 83.8% of optimal.\nUsed: 5 Protein, 5 Carbos.\nMissing: 9 Protein, 6 Carbos.\n\n"
            + "Charmander: 58.9% of optimal.\nUsed: 1 Protein, 5 Calcium.\nMissing: 15 Protein, 9 Carbos.\n\n"
            + "Total missing: 24 Protein, 15 Carbos.",
            "Hatchery", "Vitamins");
    });

    test("List the actual doses for each pokémon even when one received no vitamins", () =>
    {
        setVitaminInventory([5, 0, 0]);
        simulateHatcheryLoop(addPokemonToParty("Pikachu"), addPokemonToParty("Charmander"));

        const message = Notifier.notify.mock.lastCall[0].message;
        expect(message).toContain("Pikachu: 80.8% of optimal.\nUsed: 5 Protein.\nMissing: 9 Protein, 11 Carbos.");
        expect(message).toContain("Charmander: 53.0% of optimal.\nUsed: no vitamins.\nMissing: 16 Protein, 9 Carbos.");
    });

    test("Use the same message for retained vitamins and subsequent reminders", () =>
    {
        setVitaminInventory(noVitamins);
        const pokemon = addPokemonToParty("Pikachu", [5, 0, 0]);
        simulateHatcheryLoop(pokemon);

        const message = Notifier.notify.mock.lastCall[0].message;
        expect(pokemon.setVitaminAmount).not.toHaveBeenCalled();
        expect(message).toContain("Used: 5 Protein.\nMissing: 9 Protein, 11 Carbos.");

        Date.now.mockReturnValue(10000);
        simulateHatcheryLoop();
        expect(Notifier.notify).toHaveBeenCalledTimes(2);
        expect(Notifier.notify.mock.lastCall[0].message).toBe(message);
    });

    test("Repeat every ten seconds even when global and Hatchery notifications are off", () =>
    {
        Automation.Utils.LocalStorage.setValue(Automation.Notifications.Settings.FeatureEnabled, false);
        Automation.Utils.LocalStorage.setValue(Automation.Notifications.Settings.Hatchery, false);
        setVitaminInventory(noVitamins);

        simulateHatcheryLoop(addPokemonToParty("Pikachu"));
        Date.now.mockReturnValue(9999);
        simulateHatcheryLoop(addPokemonToParty("Charmander"));
        expect(Notifier.notify).toHaveBeenCalledTimes(1);
        expect(Notifier.notify).toHaveBeenCalledWith(expect.objectContaining({
            title: "Automation > Hatchery > Vitamins",
            type: NotificationConstants.NotificationOption.warning,
            timeout: 10000
        }));

        Date.now.mockReturnValue(10000);
        simulateHatcheryLoop();
        expect(Notifier.notify).toHaveBeenCalledTimes(2);
        expect(Automation.Notifications.sendWarningNotif).toHaveBeenLastCalledWith(
            "Not enough vitamins in stock.\nBest available breeding efficiency\n\n"
            + "Pikachu: 74.1% of optimal.\nUsed: no vitamins.\nMissing: 14 Protein, 11 Carbos.\n\n"
            + "Charmander: 53.0% of optimal.\nUsed: no vitamins.\nMissing: 16 Protein, 9 Carbos.\n\n"
            + "Total missing: 30 Protein, 20 Carbos.",
            "Hatchery", "Vitamins");

        Date.now.mockReturnValue(19999);
        simulateHatcheryLoop();
        expect(Notifier.notify).toHaveBeenCalledTimes(2);

        Date.now.mockReturnValue(20000);
        simulateHatcheryLoop();
        expect(Notifier.notify).toHaveBeenCalledTimes(3);
    });

    test("Only list occupied slots when several eggs hatch and slots refill during the cooldown", () =>
    {
        setVitaminInventory(noVitamins);
        simulateHatcheryLoop(addPokemonToParty("Pikachu"));
        completeEggSteps();

        Date.now.mockReturnValue(1000);
        simulateHatcheryLoop(addPokemonToParty("Charmander"), addPokemonToParty("Omanyte"));
        completeEggSteps(0);
        completeEggSteps(1);

        // Both replacements hatch before the next notification is allowed.
        Date.now.mockReturnValue(2000);
        simulateHatcheryLoop(addPokemonToParty("Bulbasaur"));
        expect(Notifier.notify).toHaveBeenCalledTimes(1);

        Date.now.mockReturnValue(10000);
        simulateHatcheryLoop(addPokemonToParty("Squirtle"));
        expect(Notifier.notify).toHaveBeenCalledTimes(2);
        const message = Notifier.notify.mock.lastCall[0].message;
        for (const name of ["Bulbasaur", "Squirtle"])
        {
            expect(message).toContain(name + ": ");
        }
        expect(message).not.toContain("Pikachu");

        expect(message).not.toContain("Charmander");
        expect(message).not.toContain("Omanyte");
        expect(message.match(/Used:/g)).toHaveLength(2);

        // Only the two active entries remain on the next reminder.
        Date.now.mockReturnValue(20000);
        simulateHatcheryLoop();
        const reminder = Notifier.notify.mock.lastCall[0].message;
        expect(reminder).not.toContain("Charmander");
        expect(reminder).not.toContain("Omanyte");
        expect(reminder).toContain("Bulbasaur");
        expect(reminder).toContain("Squirtle");
    });

    test("Only report the four current slots after a full hatchery turnover during cooldown", () =>
    {
        setVitaminInventory(noVitamins);
        Automation.Hatchery.__internal__nextVitaminWarning = 10000;
        const hatched = ["Vulpix", "Ponyta", "Kabuto", "Aerodactyl"];
        const breeding = ["Pikachu", "Charmander", "Bulbasaur", "Squirtle"];
        simulateHatcheryLoop(...hatched.map(name => addPokemonToParty(name)));
        for (let index = 0; index < 4; index++)
        {
            completeEggSteps(index);
        }

        Date.now.mockReturnValue(10000);
        const replacements = breeding.map(name => addPokemonToParty(name));
        simulateHatcheryLoop(...replacements);

        const message = Notifier.notify.mock.lastCall[0].message;
        expect(message.match(/Used:/g)).toHaveLength(4);
        for (const name of hatched)
        {
            expect(message).not.toContain(name);
        }
        for (const name of breeding)
        {
            expect(message).toContain(name);
        }

        const targets = replacements.map(pokemon => Automation.Hatchery.__internal__getBestVitamins(pokemon));
        const protein = targets.reduce((sum, target) => sum + target.protein, 0);
        const carbos = targets.reduce((sum, target) => sum + target.carbos, 0);
        expect(message).toContain(`Total missing: ${protein} Protein, ${carbos} Carbos.`);
    });

    test("List a returning pokémon once with its latest efficiency", () =>
    {
        setVitaminInventory(noVitamins);
        const pokemon = addPokemonToParty("Pikachu");
        simulateHatcheryLoop(pokemon);
        completeEggSteps();
        simulateHatcheryLoop();

        setVitaminInventory([5, 0, 0]);
        simulateHatcheryLoop(pokemon);
        Date.now.mockReturnValue(10000);
        simulateHatcheryLoop();

        const message = Notifier.notify.mock.lastCall[0].message;
        expect(message.match(/Pikachu/g)).toHaveLength(1);
        expect(message).toContain("Pikachu: 80.8%");
    });

    test("Update the shortage on partial restock and stop reminders even with a full hatchery", () =>
    {
        setVitaminInventory(noVitamins);
        simulateHatcheryLoop(addPokemonToParty("Pikachu"));

        for (let i = 0; i < 3; i++)
        {
            App.game.breeding.gainEgg(App.game.breeding.createEgg("Omanyte", EggType.Fossil));
        }

        setVitaminInventory([11, 0, 11]);
        Date.now.mockReturnValue(10000);
        simulateHatcheryLoop();
        expect(Automation.Notifications.sendWarningNotif).toHaveBeenLastCalledWith(
            "Not enough vitamins in stock.\nBest available breeding efficiency\n\n"
            + "Pikachu: 74.1% of optimal.\nUsed: no vitamins.\nMissing: 14 Protein, 11 Carbos.\n\n"
            + "Total missing: 3 Protein.",
            "Hatchery", "Vitamins");

        setVitaminInventory(pikachuVitamins);
        Date.now.mockReturnValue(20000);
        simulateHatcheryLoop();
        expect(Automation.Hatchery.__internal__vitaminRequirements).toBeNull();
        expect(Notifier.notify).toHaveBeenCalledTimes(2);
    });

    test("Do not add up the vitamin requirements of successive breeding cycles", () =>
    {
        setVitaminInventory(noVitamins);
        simulateHatcheryLoop(addPokemonToParty("Pikachu"));
        completeEggSteps();

        Date.now.mockReturnValue(10000);
        simulateHatcheryLoop(addPokemonToParty("Charmander"));
        const warning = Notifier.notify.mock.lastCall[0].message;
        expect(warning).not.toContain("Pikachu");
        expect(warning).toContain("Total missing: 16 Protein, 9 Carbos.");

        completeEggSteps();
        Date.now.mockReturnValue(20000);
        simulateHatcheryLoop();
        expect(Automation.Hatchery.__internal__vitaminRequirements).toBeNull();
        expect(Notifier.notify).toHaveBeenCalledTimes(2);
    });

    test("A new shortage waits for the previous notification to expire", () =>
    {
        setVitaminInventory(noVitamins);
        simulateHatcheryLoop(addPokemonToParty("Pikachu"));
        setVitaminInventory(pikachuVitamins);
        simulateHatcheryLoop();

        setVitaminInventory([16, 0, 8]);
        Date.now.mockReturnValue(5000);
        simulateHatcheryLoop(addPokemonToParty("Charmander"));
        expect(Notifier.notify).toHaveBeenCalledTimes(1);

        Date.now.mockReturnValue(10000);
        simulateHatcheryLoop();
        expect(Notifier.notify).toHaveBeenCalledTimes(2);
        expect(Automation.Notifications.sendWarningNotif).toHaveBeenLastCalledWith(
            expect.stringContaining("Total missing: 1 Carbos."), "Hatchery", "Vitamins");
    });

    test("A cheaper distribution does not dismiss an unresolved shortage", () =>
    {
        setVitaminInventory(noVitamins);
        simulateHatcheryLoop(addPokemonToParty("Pikachu"));

        setVitaminInventory([16, 0, 9]);
        const second = addPokemonToParty("Charmander");
        Date.now.mockReturnValue(10000);
        simulateHatcheryLoop(second);

        expect(getPokemonVitamins(second)).toEqual([16, 0, 9]);
        expect(Automation.Notifications.sendWarningNotif).toHaveBeenLastCalledWith(
            expect.stringContaining("Total missing: 14 Protein, 11 Carbos."), "Hatchery", "Vitamins");
        simulateHatcheryLoop(addPokemonToParty("Omanyte"));
        expect(Automation.Notifications.sendWarningNotif).toHaveBeenCalledTimes(2);
    });

    test.each(["vitamins", "hatchery"])("Stop reminders when disabling %s", (feature) =>
    {
        setVitaminInventory(noVitamins);
        simulateHatcheryLoop(addPokemonToParty("Pikachu"));

        if (feature === "vitamins")
        {
            setVitaminSettings(false, false);
        }
        else
        {
            Automation.Hatchery.toggleAutoHatchery(false);
        }

        Date.now.mockReturnValue(10000);
        simulateHatcheryLoop();
        expect(Automation.Hatchery.__internal__vitaminRequirements).toBeNull();
        expect(Notifier.notify).toHaveBeenCalledTimes(1);
    });

    test("Preserve a distribution that is already the best available", () =>
    {
        setVitaminInventory(noVitamins);
        const pokemon = addPokemonToParty("Charmander", [5, 3, 2]);
        simulateHatcheryLoop(pokemon);

        expect(pokemon.setVitaminAmount).not.toHaveBeenCalled();
        expect(Automation.Notifications.sendWarningNotif).toHaveBeenCalledWith(
            expect.stringContaining("68.7% of optimal."), "Hatchery", "Vitamins");
    });

    test("Preserve an equally efficient alternative without warning about unavailable vitamins", () =>
    {
        player.__highestRegion = GameConstants.Region.hoenn;
        setVitaminInventory(noVitamins);
        const pokemon = addPokemonToParty("Pikachu", [0, 15, 0]);
        pokemon.baseAttack = 100;
        pokemon.eggCycles = 40;

        simulateHatcheryLoop(pokemon);

        expect(pokemon.setVitaminAmount).not.toHaveBeenCalled();
        expect(Automation.Notifications.sendWarningNotif).not.toHaveBeenCalled();
    });

    test("Keep custom vitamins also retains a fallback applied to an empty pokémon", () =>
    {
        setVitaminSettings(true, true);
        setVitaminInventory([5, 5, 5]);
        const pokemon = addPokemonToParty("Pikachu");

        simulateHatcheryLoop(pokemon);
        expect(getPokemonVitamins(pokemon)).toEqual([5, 0, 5]);
        completeEggSteps();
        simulateHatcheryLoop();

        expect(getPokemonVitamins(pokemon)).toEqual([5, 0, 5]);
        expect(getVitaminInventory()).toEqual([0, 5, 0]);
    });

    test("Only the first candidate can spend the last set of vitamins", () =>
    {
        const first = addPokemonToParty("Pikachu");
        const second = addPokemonToParty("Charmander");

        simulateHatcheryLoop(first, second);

        expect(getPokemonVitamins(first)).toEqual(pikachuVitamins);
        expect(getPokemonVitamins(second)).toEqual(noVitamins);
        expect(second.breeding).toBe(true);
        expect(Automation.Notifications.sendWarningNotif).toHaveBeenCalledTimes(1);
        expect(Automation.Notifications.sendWarningNotif).toHaveBeenCalledWith(expect.stringContaining("Charmander"), "Hatchery", "Vitamins");
    });

    test("Reuse refunds from multiple hatches in the same loop", () =>
    {
        setVitaminInventory(noVitamins);
        App.game.breeding.addPokemonToHatchery(addPokemonToParty("Pikachu", [19, 0, 0]));
        App.game.breeding.addPokemonToHatchery(addPokemonToParty("Charmander", [0, 0, 6]));
        completeEggSteps(0);
        completeEggSteps(1);
        const next = addPokemonToParty("Omanyte");

        simulateHatcheryLoop(next);

        expect(getPokemonVitamins(next)).toEqual([19, 0, 6]);
        expect(getVitaminInventory()).toEqual(noVitamins);
        expect(Automation.Notifications.sendWarningNotif).not.toHaveBeenCalled();
    });

    test.each([
        [EggType.Pokemon, "Pikachu"],
        [EggType.Fire, "Charmander"],
        [EggType.Fossil, "Omanyte"]
    ])("Respect exit settings for egg type %i (%s)", (type, name) =>
    {
        const pokemon = addPokemonToParty(name, [2, 1, 0]);
        for (const keep of [true, false])
        {
            setVitaminSettings(true, keep);
            if (type === EggType.Pokemon)
            {
                App.game.breeding.addPokemonToHatchery(pokemon);
            }
            else
            {
                App.game.breeding.gainEgg(App.game.breeding.createEgg(name, type));
            }
            completeEggSteps();

            simulateHatcheryLoop();

            expect(getPokemonVitamins(pokemon)).toEqual(keep ? [2, 1, 0] : noVitamins);
        }
    });

    test("Hatch an uncaught Pokémon without touching another party member", () =>
    {
        const other = addPokemonToParty("Pikachu", pikachuVitamins);
        App.game.breeding.gainEgg(App.game.breeding.createEgg("Charmander", EggType.Fire));
        completeEggSteps();

        simulateHatcheryLoop();

        expect(App.game.party.alreadyCaughtPokemon(pokemonMap.Charmander.id)).toBe(true);
        expect(other.setVitaminAmount).not.toHaveBeenCalled();
    });

    test("Only give vitamins to the pokémon entering the last free slot", () =>
    {
        for (let i = 0; i < 3; i++)
        {
            App.game.breeding.gainEgg(App.game.breeding.createEgg("Omanyte", EggType.Fossil));
        }
        const first = addPokemonToParty("Pikachu");
        const waiting = addPokemonToParty("Charmander", [1, 0, 0]);

        simulateHatcheryLoop(first, waiting);

        simulateHatcheryLoop(waiting);

        expect(getPokemonVitamins(first)).toEqual(pikachuVitamins);
        expect(waiting.setVitaminAmount).not.toHaveBeenCalled();
        expect(Automation.Notifications.sendWarningNotif).not.toHaveBeenCalled();
    });

    test.each([
        [false, false, pikachuVitamins],
        [true, true, pikachuVitamins],
        [true, false, noVitamins]
    ])("Use current settings at hatch (apply=%s, keep=%s)", (apply, keep, expected) =>
    {
        setVitaminSettings(!apply, !keep);
        const pokemon = addPokemonToParty("Pikachu", pikachuVitamins);

        simulateHatcheryLoop(pokemon);
        setVitaminSettings(apply, keep);
        completeEggSteps();

        simulateHatcheryLoop();

        expect(getPokemonVitamins(pokemon)).toEqual(expected);
    });

    test("Ignore missing and actively breeding Pokémon", () =>
    {
        const pokemon = addPokemonToParty("Pikachu", [1, 2, 3]);
        App.game.breeding.addPokemonToHatchery(pokemon);
        for (const candidate of [null, pokemon])
        {
            Automation.Hatchery.__internal__applyOptimalVitamins(candidate, true);
            Automation.Hatchery.__internal__resetPokemonVitamins(candidate);
        }
        expect(pokemon.setVitaminAmount).not.toHaveBeenCalled();
    });

    test("Use the real Kanto optimum with no Calcium or Carbos in stock", () =>
    {
        player.__highestRegion = GameConstants.Region.kanto;
        setVitaminInventory([5, 0, 0]);
        const pokemon = addPokemonToParty("Charmander");

        simulateHatcheryLoop(pokemon);

        expect(getPokemonVitamins(pokemon)).toEqual([5, 0, 0]);
        expect(Automation.Notifications.sendWarningNotif).not.toHaveBeenCalled();
    });
});

describe(`${AutomationTestUtils.categoryPrefix}Optimal vitamin distribution`, () =>
{
    beforeEach(() =>
        {
            Automation.Hatchery.__internal__vitaminOptions.clear();
        });

    test.each(["kanto", "johto", "hoenn", "sinnoh", "unova", "kalos", "alola", "galar"])(
        "Match an exhaustive search with limited inventory in %s", (name) =>
        {
            const region = GameConstants.Region[name];
            player.__highestRegion = region;
            const limit = (region + 1) * 5;
            const stocks = [noVitamins, [40, 40, 0], [40, 40, 15], [3, 12, 8], [6, 0, 17], [0, 9, 20], [0, 0, 30]];
            for (const [baseAttack, eggCycles] of [[1, 5], [53, 20], [99, 7], [100, 8], [101, 12], [200, 40]])
            {
                const pokemon = { baseAttack, eggCycles };
                const optimal = Automation.Hatchery.__internal__getBestVitamins(pokemon);

                for (const [protein, calcium, carbos] of stocks)
                {
                    const maxCalcium = region >= GameConstants.Region.hoenn ? calcium : 0;
                    const maxCarbos = region >= GameConstants.Region.unova ? carbos : 0;
                    const maximum = getMaximumBreedingEfficiency(baseAttack, eggCycles, limit, protein, maxCalcium, maxCarbos);
                    const best = Automation.Hatchery.__internal__getBestVitamins(pokemon, { protein, calcium, carbos });

                    expect(best.protein).toBeLessThanOrEqual(protein);
                    expect(best.calcium).toBeLessThanOrEqual(maxCalcium);
                    expect(best.carbos).toBeLessThanOrEqual(maxCarbos);
                    expect(best.protein + best.calcium + best.carbos).toBeLessThanOrEqual(limit);
                    const score = calculateBreedingEfficiency(baseAttack, eggCycles, best.protein, best.calcium, best.carbos);
                    expect(score).toBeCloseTo(maximum, 10);
                    expect(best.eff).toBeCloseTo(score, 10);
                }

                // Limited inventory must not change the cached options for subsequent candidates.
                expect(Automation.Hatchery.__internal__getBestVitamins(pokemon)).toEqual(optimal);
            }
        });

    test("Share hatch times across attacks without sharing the selected vitamins", () =>
    {
        player.__highestRegion = GameConstants.Region.hoenn;
        const low = Automation.Hatchery.__internal__getBestVitamins({ baseAttack: 50, eggCycles: 40 });
        const options = Automation.Hatchery.__internal__vitaminOptions.get(40);
        const high = Automation.Hatchery.__internal__getBestVitamins({ baseAttack: 150, eggCycles: 40 });
        expect(options).toHaveLength(16);
        expect(Automation.Hatchery.__internal__vitaminOptions.get(40)).toBe(options);
        expect(low.protein).toBe(15);
        expect(high.calcium).toBe(15);
    });

    test("Discard all previous egg cycles on region changes in either direction", () =>
    {
        const { kanto, galar } = GameConstants.Region;
        for (const region of [kanto, galar, kanto])
        {
            player.__highestRegion = region;
            Automation.Hatchery.__internal__getBestVitamins({ baseAttack: 55, eggCycles: 10 });
            expect(Automation.Hatchery.__internal__vitaminOptions.size).toBe(1);
            expect(Automation.Hatchery.__internal__vitaminOptions.get(10)).toHaveLength(region === kanto ? 6 : 41);
            Automation.Hatchery.__internal__getBestVitamins({ baseAttack: 55, eggCycles: 20 });
            expect(Automation.Hatchery.__internal__vitaminOptions.size).toBe(2);
        }
    });

    test("Prefer zero doses when every Protein amount ties", () =>
    {
        // With 80 base attack and 10 cycles, (20 + p) / (10 + p / 2) is constant.
        player.__highestRegion = GameConstants.Region.kanto;
        const best = Automation.Hatchery.__internal__getBestVitamins({ baseAttack: 80, eggCycles: 10 });
        expect(best).toEqual({ protein: 0, calcium: 0, carbos: 0, eff: 2 });
    });

    test.each([
        ["kanto", 5], ["johto", 10], ["hoenn", 15],
        ["sinnoh", 20], ["unova", 25], ["kalos", 30], ["alola", 35],
        ["galar", 40]
    ])("Find the highest efficiency in %s", (name, limit) =>
    {
        const region = GameConstants.Region[name];
        player.__highestRegion = region;
        const maxCalcium = region >= GameConstants.Region.hoenn ? limit : 0;
        const maxCarbos = region >= GameConstants.Region.unova ? limit : 0;
        for (const [attack, cycles] of [[1, 5], [100, 7], [101, 8], [55, 10], [200, 40], [500, 120]])
        {
            const maximum = getMaximumBreedingEfficiency(attack, cycles, limit, limit, maxCalcium, maxCarbos);
            const pokemon = { baseAttack: attack, eggCycles: cycles };
            const { protein, calcium, carbos, eff } = Automation.Hatchery.__internal__getBestVitamins(pokemon);

            for (const amount of [protein, calcium, carbos])
            {
                expect(Number.isInteger(amount)).toBe(true);
                expect(amount).toBeGreaterThanOrEqual(0);
            }
            expect(protein + calcium + carbos).toBeLessThanOrEqual(limit);
            expect(calcium).toBeLessThanOrEqual(maxCalcium);
            expect(carbos).toBeLessThanOrEqual(maxCarbos);
            expect(eff).toBeCloseTo(calculateBreedingEfficiency(attack, cycles, protein, calcium, carbos), 10);
            expect(eff).toBeCloseTo(maximum, 10);
        }
    });
});

describe(`${AutomationTestUtils.categoryPrefix}Compatibility with the legacy vitamin optimizer`, () =>
{
    // Cover the Calcium crossover, the 300-step threshold, and rounding ties.
    const attacks = [1, 25, 40, 55, 64, 80, 99, 100, 101, 120, 150, 200, 300, 500];
    const cycles = [1, 5, 7, 8, 10, 12, 15, 20, 25, 30, 40, 80, 120];
    const regions = ["kanto", "johto", "hoenn", "sinnoh", "unova", "kalos", "alola", "galar"];

    test.each([
        ["kanto", 55, 10],
        ["hoenn", 150, 40],
        ["unova", 55, 20],
        ["galar", 200, 40]
    ])("Match the exact legacy split in %s at attack %i and cycles %i", (name, baseAttack, eggCycles) =>
    {
        const region = GameConstants.Region[name];
        player.__highestRegion = region;
        const { protein, calcium, carbos } = legacyBestVitamins(baseAttack, eggCycles, region);
        const actual = Automation.Hatchery.__internal__getBestVitamins({ baseAttack, eggCycles });
        expect(actual).toMatchObject({ protein, calcium, carbos });
    });

    test.each(regions)("Match legacy efficiency without spending extra vitamins in %s", (name) =>
    {
        const region = GameConstants.Region[name];
        player.__highestRegion = region;
        for (const eggCycles of cycles)
        {
            for (const baseAttack of attacks)
            {
                const pokemon = { baseAttack, eggCycles };
                const legacy = legacyBestVitamins(baseAttack, eggCycles, region);
                const actual = Automation.Hatchery.__internal__getBestVitamins(pokemon);
                const { protein, calcium, carbos } = actual;

                // Verify the actual doses independently, even if the reported score matches.
                const score = calculateBreedingEfficiency(baseAttack, eggCycles, protein, calcium, carbos);
                expect({ pokemon, score, reported: actual.eff }).toEqual({
                    pokemon,
                    score: expect.closeTo(legacy.eff, 10),
                    reported: expect.closeTo(legacy.eff, 10)
                });

                // Different splits can tie. The new optimizer may save doses on a tie.
                expect(protein + calcium + carbos).toBeLessThanOrEqual(
                    legacy.protein + legacy.calcium + legacy.carbos);
            }
        }
    });
});
