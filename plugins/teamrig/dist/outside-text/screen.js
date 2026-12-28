import { offerReader, shownName } from "./offers.js";
import { steeringReader } from "./steering.js";
import { drawnLines, unseenIn } from "./unseen.js";
/** How many names a flag lists before it only counts, so a text full of links stays one short line. */
const MAX_LISTED = 5;
const STEERING_SAYS = {
    assistant: 'speaks to an AI reader',
    urgency: 'presses for haste',
    license: 'names a license',
    collapsed: 'holds collapsed details',
    'image-text': 'holds a sentence as the text of an image',
};
const OFFER_SAYS = {
    repository: 'names a repository the team does not use',
    package: 'names a package the team does not use',
    link: 'links to a site the team does not use',
};
function isNamed(offer) {
    return offer.kind !== 'piped-download';
}
function nameOf(offer) {
    const name = shownName(offer.name);
    return name !== undefined && offer.kind === 'package' ? `${offer.registry} ${name}` : name;
}
/** The first names fit to be shown, and how many more there are. */
function listed(offers) {
    const names = offers.map(nameOf).filter((name) => name !== undefined).slice(0, MAX_LISTED);
    const rest = offers.length - names.length;
    return [...names, ...(rest === 0 ? [] : [`${rest} not named here`])].join(', ');
}
function offerFlags(offers) {
    const named = offers.filter(isNamed);
    const kinds = [...new Set(named.map((offer) => offer.kind))];
    return [
        ...kinds.map((kind) => ({ kind, says: `${OFFER_SAYS[kind]}: ${listed(named.filter((offer) => offer.kind === kind))}` })),
        ...(named.length === offers.length ? [] : [{ kind: 'piped-download', says: 'runs a download as it arrives' }]),
    ];
}
/**
 * The screen every outside text passes: a pure function over `sites` and the names of the AI CLIs (`assistants`). An
 * insider's text gets its unseen characters escaped as any other does, and no flags.
 */
export function textScreen(sites, assistants) {
    const offersIn = offerReader(sites);
    const steeringIn = steeringReader(assistants);
    return (text, context) => {
        const lines = drawnLines(text);
        if (context.author === 'inside') {
            return { lines, flags: [] };
        }
        const unseen = unseenIn(text, context.ownComments(text));
        return {
            lines,
            flags: [
                ...(unseen.length === 0 ? [] : [{ kind: 'unseen', says: `holds what its page does not show: ${unseen.join(', ')}` }]),
                ...offerFlags(offersIn(text, context.known)),
                ...steeringIn(text).map((sign) => ({ kind: sign, says: STEERING_SAYS[sign] })),
            ],
        };
    };
}
