import { w2sidebar } from "/lib/js/w2ui.js";
import { sanitizeNodeText } from "./utils.js";

// topHTML
const topHTML = `
    <div style="height: 30px; background-color: #f8f9fa; border-bottom: 1px solid #dee2e6; padding: 5px; display: flex; justify-content: space-between; align-items: center;">
        <span style="font-size: 11px; color: #666; text-transform: uppercase; font-weight: 600; padding-left: 5px;">agents</span>
        <div style="display: flex; gap: 5px;">
            <button id="newChatBtn" style="padding: 5px 6px; height: 24px; width: 24px; border: 1px solid #ccc; background: white; cursor: pointer; border-radius: 3px; display: flex; align-items: center; justify-content: center;" title="New Agent">
                <i class="fa fa-plus" style="font-size: 12px;"></i>
            </button>
        </div>
    </div>
`;

// Sample chat history
let chatHistory = [
  {
    id: "current",
    text: "Type a message....",
    // icon: 'fa fa-comment',
  },
];

// Track interaction type
let lastInteractionWasMouse = false;

document.addEventListener(
  "mousedown",
  function () {
    lastInteractionWasMouse = true;
  },
  true,
);

document.addEventListener(
  "keydown",
  function (e) {
    if (
      e.key === "ArrowUp" ||
      e.key === "ArrowDown" ||
      e.key === "Enter" ||
      e.key === "Tab"
    ) {
      lastInteractionWasMouse = false;
    }
  },
  true,
);

// Helper to generate unique ID
function generateChatId() {
  return "chat-" + crypto.randomUUID();
}

// Create and export SidebarChat
export const SidebarChat = new w2sidebar({
  name: "sidebar-chat",
  nodes: chatHistory,
  topHTML: topHTML,
  onClick: (event) => {
    if (lastInteractionWasMouse) {
    }
  },
  onRefresh: (event) => {
    // Bind new chat button
    let newChatBtn = document.getElementById("newChatBtn");
    if (newChatBtn) {
      newChatBtn.replaceWith(newChatBtn.cloneNode(true));
      newChatBtn = document.getElementById("newChatBtn");
      newChatBtn.addEventListener("click", () => {
        const newId = generateChatId();
        event.owner.add({
          id: newId,
          text: "New conversation",
          icon: "fa fa-comment",
          selected: true,
        });
        event.owner.select(newId);
      });
    }

    // Bind settings button
    let settingsBtn = document.getElementById("chatSettingsBtn");
    if (settingsBtn) {
      settingsBtn.replaceWith(settingsBtn.cloneNode(true));
      settingsBtn = document.getElementById("chatSettingsBtn");
      settingsBtn.addEventListener("click", () => {
      });
    }
  },
});

// Export helper functions
export function selectChat(chatId) {
  SidebarChat.select(chatId);
}

export function createNewChat() {
  const newId = generateChatId();
  SidebarChat.add({
    id: newId,
    text: "New conversation",
    icon: "fa fa-comment",
  });
  SidebarChat.select(newId);
  return newId;
}

export function updateChatTitle(chatId, title) {
  SidebarChat.set(chatId, { text: sanitizeNodeText(title) });
}

export function deleteChat(chatId) {
  SidebarChat.remove(chatId);
}

export function getSelectedChat() {
  return SidebarChat.selected;
}

export default SidebarChat;
