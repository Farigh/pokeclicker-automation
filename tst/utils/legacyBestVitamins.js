// Original hatchery optimizer kept for regression tests. Preserve its search order and early exit.
// Based on https://github.com/pokeclicker/pokeclicker-wiki/blob/main/scripts/pages/pokemon.js
function legacyBestVitamins(baseAttack, eggCycles, region)
{
    const getBreedingAttackBonus = (vitaminsUsed) =>
    {
        const attackBonusPercent = (GameConstants.BREEDING_ATTACK_BONUS + vitaminsUsed[GameConstants.VitaminType.Calcium]) / 100;
        const proteinBoost = vitaminsUsed[GameConstants.VitaminType.Protein];
        return (baseAttack * attackBonusPercent) + proteinBoost;
    };

    const calcEggSteps = (vitaminsUsed) =>
    {
        const div = 300;
        const extraCycles = (vitaminsUsed[GameConstants.VitaminType.Calcium] + vitaminsUsed[GameConstants.VitaminType.Protein]) / 2;
        const steps = (eggCycles + extraCycles) * GameConstants.EGG_CYCLE_MULTIPLIER;
        return steps <= div ? steps : Math.round(((steps / div) ** (1 - vitaminsUsed[GameConstants.VitaminType.Carbos] / 70)) * div);
    };

    const getEfficiency = (vitaminsUsed) =>
    {
        return (getBreedingAttackBonus(vitaminsUsed) / calcEggSteps(vitaminsUsed)) * GameConstants.EGG_CYCLE_MULTIPLIER;
    };

    let res = {
        protein: 0,
        calcium: 0,
        carbos: 0,
        eff: getEfficiency([0, 0, 0])
    };

    const totalVitamins = Math.min((region + 1) * 5, 40);

    let carbos = (region >= GameConstants.Region.unova ? totalVitamins : 0) + 1;
    while (carbos-- > 0)
    {
        let calcium = (region >= GameConstants.Region.hoenn ? totalVitamins - carbos : 0) + 1;
        while (calcium-- > 0)
        {
            let protein = (totalVitamins - (carbos + calcium)) + 1;
            while (protein-- > 0)
            {
                const eff = getEfficiency([protein, calcium, carbos]);

                if (eff < res.eff)
                {
                    break;
                }

                res = { protein, calcium, carbos, eff };
            }
        }
    }

    return res;
}
