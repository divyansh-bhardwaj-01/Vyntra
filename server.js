const express = require("express");
const bcrypt = require("bcrypt");
const crypto = require("crypto");
const http = require("http");
const { MongoClient, ObjectId } = require("mongodb");
const { Server } = require("socket.io");
require("dotenv").config({ path: __dirname + "/.env" });

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.json());
app.use(express.urlencoded({ extended: false }));
app.use(express.static(__dirname + "/public"));
app.set("view engine", "ejs");
app.set("views", __dirname + "/views");

let roomsCollection;
const pendingPasswords = new Set();
const tickets = new Map();
const roomParticipants = new Map();
const roomMessages = new Map();
const roomTimers = new Map();
const closingRooms = new Set();
const emptyRoomDelay = 5 * 60 * 1000;

// Rejoining a room cancels its pending deletion.
function cancelRoomTimer(roomId) {
    clearTimeout(roomTimers.get(roomId));
    roomTimers.delete(roomId);
}

function startRoomTimer(roomId) {
    cancelRoomTimer(roomId);
    const timer = setTimeout(() => {
        roomTimers.delete(roomId);
        if (!roomParticipants.has(roomId)) {
            deleteRoom(roomId);
        }
    }, emptyRoomDelay);
    roomTimers.set(roomId, timer);
}

function removeTicket(ticket) {
    const member = tickets.get(ticket);
    if (member) {
        clearTimeout(member.timer);
        tickets.delete(ticket);
    }
}

async function deleteRoom(roomId) {
    if (closingRooms.has(roomId)) {
        return;
    }
    closingRooms.add(roomId);
    cancelRoomTimer(roomId);

    try {
        await roomsCollection.deleteOne({ _id: new ObjectId(roomId) });
        for (const [ticket, member] of tickets) {
            if (member.roomId === roomId) {
                removeTicket(ticket);
            }
        }
        io.to(roomId).emit("meeting-ended");
        io.in(roomId).disconnectSockets(true);
    } catch (error) {
        console.error("Room deletion failed:", error);
        if (roomParticipants.has(roomId)) {
            io.to(roomId).emit("end-failed");
        } else {
            startRoomTimer(roomId);
        }
    } finally {
        closingRooms.delete(roomId);
    }
}

function showHome(res, roomId, error, creating = false) {
    res.render("index", { roomId, error, creating });
}

app.get("/", (req, res) => {
    const roomId = req.query.roomId || "";
    if (roomId && (typeof roomId !== "string" || !ObjectId.isValid(roomId))) {
        return showHome(res, "", "Invalid Room ID!");
    }
    showHome(res, roomId, "");
});

function checkDetails(name, password) {
    if (typeof name !== "string" || !name.trim() ||
        typeof password !== "string" || !password.trim()) {
        return "Please enter name and password!";
    }

    // bcrypt only checks the first 72 bytes.
    if (Buffer.byteLength(password) > 72) {
        return "Please use a shorter password (maximum 72 bytes).";
    }
    return "";
}

// Direct joining uses the password to identify the room.
async function findRoomByPassword(password) {
    const rooms = roomsCollection.find({}, { projection: { password: 1 } });
    for await (const room of rooms) {
        if (await bcrypt.compare(password, room.password)) {
            return room;
        }
    }
    return null;
}

app.post("/create-room", async (req, res) => {
    const { name, password } = req.body || {};
    const error = checkDetails(name, password);
    if (error) {
        return showHome(res, "", error, true);
    }

    // Prevent two requests from creating the same room at the same time.
    const inUse = "This password is already in use. Please choose another password!";
    if (pendingPasswords.has(password)) {
        return showHome(res, "", inUse, true);
    }
    pendingPasswords.add(password);

    try {
        if (await findRoomByPassword(password)) {
            return showHome(res, "", inUse, true);
        }
        const hostKey = crypto.randomUUID();
        const result = await roomsCollection.insertOne({
            hostName: name.trim(),
            password: await bcrypt.hash(password, 10),
            hostKey: hostKey,
            autoDelete: true
        });
        startRoomTimer(result.insertedId.toString());
        res.redirect("/room/" + result.insertedId + "?hostKey=" + hostKey);
    } catch (error) {
        console.error(error);
        showHome(res, "", "Could not create the room!", true);
    } finally {
        pendingPasswords.delete(password);
    }
});

// A ticket lets the browser connect to the correct meeting after login.
function expireTicket(ticket) {
    return setTimeout(() => tickets.delete(ticket), 5 * 60 * 1000);
}

function openMeeting(res, room, userName, isHost = false) {
    const roomId = room._id.toString();
    const ticket = crypto.randomUUID();
    tickets.set(ticket, { roomId, userName, isHost, timer: expireTicket(ticket) });

    res.set("Cache-Control", "no-store");
    res.set("Referrer-Policy", "no-referrer");
    res.render("room", { roomId, userName, ticket, isHost });
}

app.get("/room/:roomId", async (req, res) => {
    const roomId = req.params.roomId;
    if (!ObjectId.isValid(roomId)) {
        return showHome(res, "", "Invalid Room ID!");
    }
    try {
        const room = await roomsCollection.findOne({ _id: new ObjectId(roomId) });
        if (!room) {
            return showHome(res, "", "Room not found!");
        }
        if (room.hostKey && req.query.hostKey === room.hostKey) {
            return openMeeting(res, room, room.hostName, true);
        }
        res.redirect("/?roomId=" + roomId);
    } catch (error) {
        console.error(error);
        showHome(res, "", "Could not open the room!");
    }
});

app.post("/join-room", async (req, res) => {
    const { name, password, roomId = "" } = req.body || {};
    if (typeof roomId !== "string" || (roomId && !ObjectId.isValid(roomId))) {
        return showHome(res, "", "Invalid Room ID!");
    }
    const error = checkDetails(name, password);
    if (error) {
        return showHome(res, roomId, error);
    }

    try {
        let room;
        if (roomId) {
            // An invitation must match this specific room.
            room = await roomsCollection.findOne({ _id: new ObjectId(roomId) });
            if (!room) {
                return showHome(res, "", "Room not found!");
            }
            if (!await bcrypt.compare(password, room.password)) {
                return showHome(res, roomId, "Incorrect room password!");
            }
        } else {
            room = await findRoomByPassword(password);
            if (!room) {
                return showHome(res, "", "Incorrect room password!");
            }
        }
        openMeeting(res, room, name.trim());
    } catch (error) {
        console.error(error);
        showHome(res, roomId, "Could not join the room!");
    }
});

// Only browsers that passed the room checks can connect.
io.use(async (socket, next) => {
    const ticket = socket.handshake.auth.ticket;
    const member = tickets.get(ticket);
    if (!member) {
        return next(new Error("Please join the meeting again."));
    }
    // The meeting might have ended while the camera prompt was open.
    const roomId = member.roomId;
    try {
        const room = await roomsCollection.findOne(
            { _id: new ObjectId(roomId) },
            { projection: { _id: 1 } }
        );
        if (!room || closingRooms.has(roomId) || !tickets.has(ticket)) {
            return next(new Error("This meeting has ended."));
        }
    } catch (error) {
        return next(new Error("Could not check the meeting. Please try again."));
    }

    // Use the role stored by openMeeting, never a role sent by the browser.
    clearTimeout(member.timer);
    socket.data = { roomId, userName: member.userName, isHost: member.isHost };
    const previous = io.sockets.sockets.get(member.socketId);
    if (previous) {
        previous.disconnect(true);
        clearTimeout(member.timer);
    }
    member.socketId = socket.id;
    next();
});

io.on("connection", (socket) => {
    const { roomId, userName, isHost } = socket.data;
    cancelRoomTimer(roomId);
    const ticket = socket.handshake.auth.ticket;

    if (!roomParticipants.has(roomId)) {
        roomParticipants.set(roomId, []);
        roomMessages.set(roomId, []);
    }

    const participants = roomParticipants.get(roomId);
    const messages = roomMessages.get(roomId);
    const participant = { userName, socketId: socket.id, isHost, sharing: false };
    participants.push(participant);
    socket.join(roomId);

    socket.emit("previous-messages", messages);
    io.to(roomId).emit("participants-update", participants);
    // Only existing members send offers to the newcomer.
    socket.to(roomId).emit("user-joined", participant);

    socket.on("screen-sharing", (sharing) => {
        participant.sharing = sharing === true;
        io.to(roomId).emit("participants-update", participants);
    });

    socket.on("remove-participant", (id) => {
        if (!isHost || closingRooms.has(roomId)) {
            return;
        }
        const target = io.sockets.sockets.get(id);
        if (!target || target.data.roomId !== roomId || target.data.isHost) {
            return;
        }
        removeTicket(target.handshake.auth.ticket);
        target.emit("removed-from-room");
        target.disconnect(true);
    });

    socket.on("end-meeting", () => {
        if (isHost) {
            deleteRoom(roomId);
        }
    });

    socket.on("send-message", (data) => {
        if (!data || typeof data.message !== "string" || !data.message.trim()) {
            return;
        }
        const message = { userName, message: data.message.trim() };
        messages.push(message);
        io.to(roomId).emit("receive-message", message);
    });

    // Forward each WebRTC message only to a participant in this room.
    function forward(eventName, field) {
        socket.on(eventName, (data) => {
            if (!data || !data[field] || data.targetSocketId === socket.id) {
                return;
            }
            const target = io.sockets.sockets.get(data.targetSocketId);
            if (target && target.rooms.has(roomId)) {
                target.emit(eventName, { from: socket.id, [field]: data[field] });
            }
        });
    }

    forward("webrtc-offer", "offer");
    forward("webrtc-answer", "answer");
    forward("webrtc-ice-candidate", "candidate");

    socket.on("disconnect", () => {
        // Keep the ticket briefly in case the network reconnects.
        const member = tickets.get(ticket);
        if (member && member.socketId === socket.id) {
            member.timer = expireTicket(ticket);
        }

        participants.splice(participants.indexOf(participant), 1);
        io.to(roomId).emit("user-left", { socketId: socket.id });
        io.to(roomId).emit("participants-update", participants);

        if (participants.length === 0) {
            roomParticipants.delete(roomId);
            roomMessages.delete(roomId);
            if (!closingRooms.has(roomId)) {
                startRoomTimer(roomId);
            }
        }
    });
});

async function startServer() {
    if (!process.env.MONGODB_URI) {
        console.error("MONGODB_URI is missing in your .env file");
        process.exit(1);
    }

    try {
        const client = new MongoClient(process.env.MONGODB_URI);
        await client.connect();
        roomsCollection = client.db("vyntra").collection("rooms");
        // After a restart, give rooms created by this version a fresh grace period.
        const rooms = roomsCollection.find({ autoDelete: true }, { projection: { _id: 1 } });
        for await (const room of rooms) {
            startRoomTimer(room._id.toString());
        }
        server.listen(5300, () => {
            console.log("Vyntra server is running on http://localhost:5300");
        });
    } catch (error) {
        console.error("MongoDB connection failed:", error.message);
        process.exit(1);
    }
}

startServer();
