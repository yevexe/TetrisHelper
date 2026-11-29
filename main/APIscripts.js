
let players = { 1: null, 2: null };
let latestLeaderboardRequest = 0;
//When the oldest data in the table was fetched from Jstris (seconds), null if some player was never refreshed
let oldestUpdate = null;
//Same order as the stats in COMPARISON_STATS
const LEADERBOARD_COLUMNS = ["TopTime", "WorstTime", "PlayingFor", "GamesPlayed", "AvgTime"];
//The variants of each mode in button order, with the same labels the server and the database use
const MODE_TYPES = {
    sprint:   ["40L", "20L", "100L", "1000L"],
    cheese:   ["10L", "18L", "100L"],
    survival: ["standard"],
    ultra:    ["standard"]
};
const NOT_FOUND_MESSAGE = "Couldn't find a player with that username. Please check the spelling.";
const SERVER_ERROR_MESSAGE = "Something went wrong on our side, please try again later.";
//Success messages close by themselves, errors and warnings stay until the user closes them
const SUCCESS_TOAST_MS = 5000;
const DAYS_AND_GAMES = [{ label: "Playing For (days)", key: "days", higherIsBetter: true }, { label: "Games Played", key: "games", higherIsBetter: true }];
//Sprint and Cheese are timed races, so the lowest time is best (min is the top time)
const RACE_STATS = [
    { label: "Top Time", key: "min", unit: "s" },
    { label: "Worst Time", key: "max", unit: "s" },
    ...DAYS_AND_GAMES,
    { label: "Average Time", key: "avg", unit: "s" }
];
const COMPARISON_STATS = {
    sprint: RACE_STATS,
    cheese: RACE_STATS,
    //Survival is how long the player lasted, so the highest time is best (max is the top time)
    survival: [
        { label: "Top Time", key: "max", unit: "s", higherIsBetter: true },
        { label: "Worst Time", key: "min", unit: "s", higherIsBetter: true },
        ...DAYS_AND_GAMES,
        { label: "Average Time", key: "avg", unit: "s", higherIsBetter: true }
    ],
    //Ultra is a points score, not a time, so the highest score is best (max is the top score)
    ultra: [
        { label: "Top Score", key: "max", higherIsBetter: true },
        { label: "Worst Score", key: "min", higherIsBetter: true },
        ...DAYS_AND_GAMES,
        { label: "Average Score", key: "avg", higherIsBetter: true, round: true }
    ]
};
console.log("Connecting to main server.....");

//CONNECTING TO THE SERVER
LoadLeaderboard().then(loaded => {
    if(!loaded && confirm("Could not connect to the leaderboard server.\n\nWould you like to reload the page?\n\n(If you don't, the leaderboard won't be available.)")){
        window.location.reload();
    }
});

  //regardless of if the user can connect to the server or not, they should still be able to use the website
  document.querySelectorAll(".submitButton").forEach(submitButton => submitButton.onclick = (event) => (event.preventDefault(), SubmitButtonClick(submitButton)));

async function DeleteEntry(username) {
  try {
    const res = await fetch(
      `/api/leaderboard?username=${encodeURIComponent(username)}`,
      { method: 'DELETE' }
    );
    //429 means this address deleted too many players this hour, the server says when to try again
    if (res.status === 429) {
      ShowToast("error", (await res.json()).error);
      return;
    }
    //404 means someone else already deleted this player, so the table only needs to catch up
    if (res.status !== 200 && res.status !== 404) throw new Error(`Status code: ${res.status}`);
    console.log(res.status === 200 ? "Deleted successfully" : "Player was already deleted");
  } catch (err) {
    console.error("Failed to delete:", err);
    ShowToast("error", "Couldn't delete this player. Please try again.");
    return;
  }
  await LoadLeaderboard();
}

function createDeleteBtn(username, displayName) {
    let td = document.createElement("td");
    let btn = document.createElement("button");
    btn.textContent = "×";
    btn.classList.add("delete-btn");
    btn.onclick = async function(e) {
        e.stopPropagation();
        if (confirm("Delete " + displayName + " from the leaderboard?")) {
            btn.disabled = true;
            try {
                await DeleteEntry(username);
            } finally {
                btn.disabled = false;
            }
        }
    };
    td.appendChild(btn);
    return td;
}

//Asks the server for one mode and type, the rows come back already sorted best first
//Always shows what the highlighted tab and button say, whichever one of them was just clicked
async function LoadLeaderboard(){
    const requestId = ++latestLeaderboardRequest;
    const mode = document.querySelector(".ld-GameModeName.active-tab").textContent.toLowerCase();
    const type = SelectedLeaderboardButton().dataset.type;
    try {
        const res = await fetch(`/api/leaderboard?mode=${mode}&type=${encodeURIComponent(type)}`);
        if(!res.ok) throw new Error(`Status code: ${res.status}`);
        const rows = await res.json();
        //a slower response from an earlier click should not replace what the user just asked for
        if(requestId === latestLeaderboardRequest){
            console.log('Leaderboard:', rows);
            UpdateLeaderboardWithDatabaseInformation(rows, mode);
        }
        return true;
    } catch(err) {
        console.error('Error loading leaderboard:', err);
        //don't leave the old mode's numbers showing under the newly selected tab, say why the table is empty instead
        if(requestId === latestLeaderboardRequest){
            UpdateLeaderboardWithDatabaseInformation([], mode);
            const message = document.createElement("td");
            message.colSpan = document.querySelectorAll(".leaderboard-table thead th").length;
            message.classList.add("table-message");
            message.textContent = "Couldn't load the leaderboard. Please try again later.";
            document.getElementById("leaderboardBody").appendChild(document.createElement("tr")).appendChild(message);
        }
        return false;
    }
}

//Only changes the header's text, so the sorting arrow inside it stays
function SetLeaderboardHeaders(mode){
    COMPARISON_STATS[mode].forEach((stat, i) => {
        document.querySelector(`th#${LEADERBOARD_COLUMNS[i]}`).firstChild.nodeValue = stat.label.replace("Average", "Avg.") + (stat.unit ? ` (${stat.unit})` : "");
    });
}

//The old rows are only replaced here once the new ones are ready, emptying the table any earlier makes the page jump up
function UpdateLeaderboardWithDatabaseInformation(rows, mode){
    const body = document.getElementById("leaderboardBody");
    body.textContent = "";
    SetLeaderboardHeaders(mode);
    rows.forEach((row, i) => body.appendChild(CreateLeaderboardRow(i + 1, row, mode)));

    //the whole table is only as fresh as its oldest player
    const updates = rows.map(row => row.updated_at);
    oldestUpdate = updates.length && !updates.includes(null) ? Math.min(...updates) : null;
    ShowUpdatedAgo(rows.length > 0);
}

//Only recalculates the text from the time it already has, it never asks the server for anything
function ShowUpdatedAgo(hasRows = true){
    const label = document.getElementById("updatedAgo");
    if(!hasRows){
        label.textContent = "";
        return;
    }
    if(oldestUpdate === null){
        label.textContent = "Not updated yet";
        return;
    }
    const minutes = Math.max(0, Math.floor((Date.now() / 1000 - oldestUpdate) / 60));
    if(minutes < 1) label.textContent = "Updated just now";
    else if(minutes < 60) label.textContent = `Updated ${minutes} min ago`;
    else if(minutes < 24 * 60) label.textContent = `Updated ${Math.floor(minutes / 60)} h ago`;
    else label.textContent = `Updated ${Math.floor(minutes / (24 * 60))} d ago`;
}
setInterval(() => ShowUpdatedAgo(document.querySelectorAll(".leaderboard-entry").length > 0), 60 * 1000);

function CreateLeaderboardRow(num, row, mode){
    let newEntry = document.createElement("tr");
    newEntry.classList.add("leaderboard-entry");
    newEntry.dataset.username = row.username;

    let number = document.createElement("td");
    number.textContent = num;
    number.dataset.column = "num";
    newEntry.appendChild(number);

    let name = document.createElement("td");
    name.textContent = row.display_name;
    name.dataset.column = "name";
    newEntry.appendChild(name);

    COMPARISON_STATS[mode].forEach((stat, i) => {
        const value = row[stat.key];
        let cell = document.createElement("td");
        cell.textContent = value ? `${stat.round ? Math.round(value) : value}` : "—";
        cell.dataset.column = LEADERBOARD_COLUMNS[i];
        newEntry.appendChild(cell);
    });
    newEntry.appendChild(createDeleteBtn(row.username, row.display_name));
    return newEntry;
}

[["username", 1], ["username1", 2]].forEach(([inputId, slot]) => {
    document.getElementById(inputId).addEventListener('input', function() {
        if (this.value.trim() === '') {
            players[slot] = null;
            RenderComparison();
        }
    });
    //Enter searches like the SUBMIT button next to the field, and does nothing while that button is busy
    document.getElementById(inputId).addEventListener('keydown', function(event) {
        if (event.key === "Enter") document.getElementById(slot === 2 ? "submitButton1" : "submitButton").click();
    });
});

async function SubmitButtonClick(submitButton){
    const slot = submitButton.id === "submitButton1" ? 2 : 1;
    const username = document.getElementById(slot === 2 ? "username1" : "username").value.trim();

    if(username === ""){
        ShowToast("error", "Empty Input! Please enter a username.");
        return;
    }

    players[slot] = null;
    RenderComparison();

    //only this player's button waits for the answer, the other player can still be searched
    submitButton.disabled = true;
    try {
        const { player, error } = await RequestPlayer(username);
        if(error){
            ShowToast("error", error);
            return;
        }
        if(player.warning) ShowToast("warning", player.warning);
        players[slot] = player;
        RenderComparison();
        await LoadLeaderboard();
    } finally {
        submitButton.disabled = false;
    }
}

//Asks the server to add or refresh a player, the server gets the stats from Jstris itself
//Returns { player } or { error } with a message for the user
async function RequestPlayer(username){
    try {
        const res = await fetch('/api/leaderboard', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ username })
        });
        const data = await res.json();
        if(res.status === 404) return { error: NOT_FOUND_MESSAGE };
        if(res.status === 500) return { error: SERVER_ERROR_MESSAGE };
        if(!res.ok) return { error: data.error || SERVER_ERROR_MESSAGE };
        return { player: data };
    } catch(err) {
        console.error('Error requesting player:', err);
        return { error: "Couldn't reach the server. Please try again." };
    }
}

//Shows a message in the corner of the page instead of a blocking alert.
//kind is "error", "warning" or "success", items become a bulleted list under the title
function ShowToast(kind, title, items = []){
    const toast = document.createElement("div");
    toast.classList.add("toast", `toast-${kind}`);

    const text = document.createElement("p");
    text.textContent = title;
    toast.appendChild(text);

    if(items.length){
        const list = document.createElement("ul");
        for(const item of items){
            const line = document.createElement("li");
            line.textContent = item;
            list.appendChild(line);
        }
        toast.appendChild(list);
    }

    const close = document.createElement("button");
    close.type = "button";
    close.classList.add("toast-close");
    close.textContent = "×";
    close.setAttribute("aria-label", "Close message");
    close.onclick = () => toast.remove();
    toast.appendChild(close);

    document.getElementById("toasts").appendChild(toast);
    if(kind === "success") setTimeout(() => toast.remove(), SUCCESS_TOAST_MS);
}

//functions for using the buttons on the leaderboard
document.querySelectorAll(".ld-GameModeName").forEach(modeTab => modeTab.onclick = () => GameModeClick(modeTab))

function GameModeClick(modeTab){
    document.querySelectorAll(".ld-GameModeName").forEach(btn => btn.classList.remove("active-tab"));
    modeTab.classList.add("active-tab");
    SetModeButtons(document.querySelector(".buttonGroupContainer.leaderboard"), modeTab.textContent.toLowerCase());
    LoadLeaderboard();
}

//Gives each button slot this mode's variant and hides the slots the mode doesn't have, a hidden button can't stay selected
function SetModeButtons(buttonGroup, mode){
    const types = MODE_TYPES[mode];
    for(const button of buttonGroup.querySelectorAll("button")) {
        const type = types[button.dataset.slot];
        if(type){
            button.dataset.type = type;
            //survival and ultra have a single variant, so their only button shows the mode's name
            button.textContent = type === "standard" ? mode.toUpperCase() : type;
        }
        button.style.opacity = type ? "1" : "0";
        button.style.pointerEvents = type ? "auto" : "none";
    }

    const selected = buttonGroup.querySelector(".active-type-button");
    if(!types[selected.dataset.slot]){
        selected.classList.remove("active-type-button");
        buttonGroup.querySelector('[data-slot="0"]').classList.add("active-type-button");
    }
}

let buttons = document.querySelector(".buttonGroupContainer.leaderboard");
        for(const button of buttons.querySelectorAll("button")) {
            button.onclick = () => GameTypeClick(button, buttons.querySelectorAll("button"))
        }

function SelectedLeaderboardButton(){
    return document.querySelector(".buttonGroupContainer.leaderboard .active-type-button");
}

function GameTypeClick(typeButton, allButtons){
    allButtons.forEach(btn => btn.classList.remove("active-type-button"));
    typeButton.classList.add("active-type-button");
    LoadLeaderboard();
}
//functions for the comparison window
//Each player's column has its own tabs and buttons, clicking on either side updates both
document.querySelectorAll(".cmp-GameModeName").forEach(modeTab => modeTab.onclick = () => {
    document.querySelectorAll(".cmp-GameModeName").forEach(tab => tab.classList.toggle("active-tab", tab.textContent === modeTab.textContent));
    document.querySelectorAll(".buttonGroupContainer.comparison").forEach(buttonGroup => SetModeButtons(buttonGroup, modeTab.textContent.toLowerCase()));
    RenderComparison();
});

document.querySelectorAll(".buttonGroupContainer.comparison button").forEach((typeButton, _, allButtons) => typeButton.onclick = () => {
    allButtons.forEach(button => button.classList.toggle("active-type-button", button.dataset.slot === typeButton.dataset.slot));
    RenderComparison();
});

//The server only keeps variants a player has played, so a missing record means they never played it
function FindRecord(player, mode, type){
    return player?.records.find(record => record.mode === mode && record.type === type);
}

function RenderComparison(){
    const mode = document.querySelector(".cmp-GameModeName.active-tab").textContent.toLowerCase();
    const type = document.querySelector(".buttonGroupContainer.comparison .active-type-button").dataset.type;
    const games = { 1: FindRecord(players[1], mode, type), 2: FindRecord(players[2], mode, type) };

    document.querySelectorAll(".comparisonResults").forEach(results => results.hidden = !players[1] && !players[2]);

    for(const [slot, otherSlot] of [[1, 2], [2, 1]]){
        const side = document.getElementById("playerStats" + slot);
        side.textContent = "";
        if(!players[slot]) continue;

        const played = !!games[slot];
        side.classList.toggle("noModeData", !played);

        const name = document.createElement("h4");
        name.textContent = players[slot].displayName;
        side.appendChild(name);

        for(const stat of COMPARISON_STATS[mode]){
            const row = document.createElement("div");
            row.classList.add("statRow");
            const label = document.createElement("b");
            label.textContent = stat.label + ":";
            row.appendChild(label);

            const value = document.createElement("span");
            if(played){
                const mine = games[slot][stat.key];
                value.textContent = `${stat.round ? Math.round(mine) : mine}${stat.unit || ""}`;

                //whoever played a mode the other player never touched wins every stat in it
                const theirs = games[otherSlot] ? games[otherSlot][stat.key] : null;
                const wins = players[otherSlot] && (theirs === null || (stat.higherIsBetter ? mine > theirs : mine < theirs));
                value.classList.toggle("stat-winner", !!wins);
            }
            row.appendChild(value);
            side.appendChild(row);
        }
    }
}

let sortClickCount = 0;
let lastSortedColumn = null;

document.querySelectorAll("th").forEach(header => (header.id !== "num" && header.id !== "deleteCol") ? header.onclick = () => LeaderBoardTableEntrySort(header) : null);
//The arrow and the underline come from CSS, which reads the header's aria-sort attribute
function LeaderBoardTableEntrySort(header){

    for (const th of document.querySelectorAll("th")){
        th.removeAttribute("aria-sort");
    }
    if (lastSortedColumn !== header.id) {
        sortClickCount = 0;
        lastSortedColumn = header.id;
    }
    sortClickCount++;
    //the first click on a column sorts it from the highest value down
    const descending = sortClickCount % 2 === 1;
    header.setAttribute("aria-sort", descending ? "descending" : "ascending");

    sortLeaderboardRows(header.id, descending ? "DESC" : "ASC");
}

function sortLeaderboardRows(columnId, type) {
    let rows = Array.from(document.querySelectorAll(".leaderboard-entry"));
    const direction = type === "ASC" ? 1 : -1;

    rows.sort((a, b) => {
        let textA = a.querySelector(`[data-column="${columnId}"]`)?.textContent.trim() || "";
        let textB = b.querySelector(`[data-column="${columnId}"]`)?.textContent.trim() || "";
        //rows without data ("—") always go to the bottom, whichever way the column is sorted
        if (textA === "—") return textB === "—" ? 0 : 1;
        if (textB === "—") return -1;
        if (columnId === "name") return direction * textA.localeCompare(textB, undefined, { numeric: true });
        return direction * (parseFloat(textA) - parseFloat(textB));
    });

    let parent = document.getElementById("leaderboardBody");
    parent.textContent = "";
    rows.forEach((row, i) => {
        row.firstElementChild.textContent = i + 1;
        parent.appendChild(row);
    });
}

document.getElementById('refreshButton').onclick = RefreshLeaderboard;

//Asks the server about every player in the table one by one, the server only goes to Jstris
//for players whose data is older than a minute. Problems are collected into one message at the end
async function RefreshLeaderboard() {
    const refreshButton = document.getElementById('refreshButton');
    refreshButton.disabled = true;

    try {
        const usernames = Array.from(document.querySelectorAll('#leaderboardBody .leaderboard-entry'), row => row.dataset.username);
        const problems = [];
        for (const [i, username] of usernames.entries()) {
            refreshButton.textContent = `Refreshing ${i + 1}/${usernames.length}…`;
            const { player, error } = await RequestPlayer(username);
            if (error) problems.push(`${username}: ${error}`);
            else if (player.warning) problems.push(player.warning);
        }

        await LoadLeaderboard();
        if (problems.length) ShowToast("warning", `Refreshed ${usernames.length - problems.length} of ${usernames.length} players:`, problems);
        else ShowToast("success", `Refreshed ${usernames.length} players`);
    } finally {
        refreshButton.textContent = 'Refresh';
        refreshButton.disabled = false;
    }
}




