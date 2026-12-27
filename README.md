# Vyntra
Open Vyntra on Render · Run locally · How it works

Vyntra is a browser-based video meeting app for small groups. Create a password-protected room, invite friends, and share your screen while you talk. Guests need a display name and the room password to join. No account or app installation is required.
Start a meeting
1. Open Vyntra and select Create Room.
2. Enter your name and a new room password. Allow camera and microphone access when prompted.
3. Select Copy Link and send the invitation to your guests. Share the room password separately.
4. Guests can follow the link or enter their name and the room password directly on the home page.
[!IMPORTANT]
Hosts should use Copy Link to invite guests. The host's address bar contains a private hostKey that grants access to host controls.

In the meeting
Action	What happens
Mute or turn off the camera	Control your microphone and camera independently.
Share Screen	Show your screen in place of your camera on supported browsers. Stopping the share restores your previous camera state.
Chat	Send messages to everyone in the room. Participants who join later can read the current chat.
Participants	See who is connected and identify the host. The host can remove a participant.
Leave Meeting	Disconnect yourself. The meeting continues for anyone still in the room.
End for Everyone	The host disconnects everyone and deletes the room immediately.
When the last person leaves, Vyntra clears the chat and starts a five-minute timer. If someone reconnects in time, the room stays available. Otherwise, Vyntra deletes the room from MongoDB and its password becomes available again.
Run locally
Install Node.js 20.19 or newer with npm. Start a local MongoDB server or use a MongoDB Atlas connection string.
1. Install dependencies
Open a terminal in the project folder containing package.json and run:
npm ci
2. Connect MongoDB
Create a file named .env next to server.js. For a local MongoDB server, use:
MONGODB_URI=mongodb://127.0.0.1:27017
For Atlas, replace the local URI with your connection string. Vyntra uses the rooms collection in the vyntra database. Keep .env out of Git and never commit database credentials.
3. Start the app
npm start
Open http://localhost:5300 on the same computer. To test with a phone or a friend on another network, use the HTTPS deployment.
How it works
Express handles room creation and verifies passwords with bcrypt. After verification, the server issues a temporary ticket. The browser presents this ticket when it connects to Socket.IO, so the server can associate the connection with the correct room, participant, and role.
```mermaid
sequenceDiagram
    participant H as Host browser
    participant S as Vyntra server
    participant D as MongoDB
    participant G as Guest browser
    H->>S: Create a room
    S->>D: Save room and password hash
    S-->>H: Return meeting page and host ticket
    H->>S: Connect with host ticket
    G->>S: Join with name and password
    S->>D: Look up room
    D-->>S: Return room record
    S-->>G: Verify password and issue guest ticket
    G->>S: Connect with guest ticket
    S-->>H: Announce new participant
    H->>S: Send WebRTC offer
    S->>G: Forward offer
    G->>S: Send answer
    S->>H: Forward answer
    H->>G: Stream audio and video over WebRTC
    G->>H: Stream audio and video over WebRTC
```
Socket.IO also relays network connection details (ICE candidates), chat messages, and participant updates. WebRTC carries the audio, video, and shared screen between browsers.
Project structure
Path	Responsibility
[server.js](server.js)	Node.js and Express routes, MongoDB access, Socket.IO events, host permissions, and room cleanup
[index.ejs](views/index.ejs)	Home page with join and create forms
[room.ejs](views/room.ejs)	Meeting layout, chat, participant list, and controls
[room.js](public/js/room.js)	Browser media permissions, WebRTC connections, screen sharing, and live updates
public/css	Responsive styles for the home and meeting pages
Deployment and testing
Vyntra runs as a Node.js web service on Render. Use npm ci as the build command and npm start as the start command. Set MONGODB_URI in the service environment to a database reachable from Render.

To check a deployment, open the invitation in a second browser or on another device. Confirm that both names appear, send a chat message, start and stop screen sharing, then try Leave Meeting and End for Everyone separately.
Current limitations
- Network connectivity. The app uses STUN without a TURN relay. On restrictive networks, chat may work even when audio or video cannot connect.
- Server restarts. Chat history, participant lists, and connection tickets live in server memory. After a restart, participants need to rejoin.
- Room size. Each browser connects directly to the other participants, so larger calls require more upload bandwidth and processing power.
- 
Built by Divyansh Bhardwaj.
