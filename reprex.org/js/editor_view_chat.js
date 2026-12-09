// Chat panel - placeholder for larger chat module integration
// The actual chat functionality will be provided by an external chat module

const chatHTML = `
    <div style="display: flex; flex-direction: column; height: 100%; padding: 10px;">
        <div style="color: #666; font-size: 12px; text-align: center; margin-top: 20px;">
            Chat interface will be integrated here.
        </div>
    </div>
`;

// Initialize chat panel with external chat module
export function initChat(chatModule) {
  const container = document.getElementById("chat-panel-container");
  if (!container) return;

  if (chatModule) {
    // Use external chat module
    chatModule.render(container);
  } else {
    // Show placeholder
    container.innerHTML = chatHTML;
  }
}
