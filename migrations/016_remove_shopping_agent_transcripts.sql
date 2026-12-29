UPDATE shopping_conversations
SET conversation = conversation - 'agentTurns'
WHERE conversation ? 'agentTurns';
