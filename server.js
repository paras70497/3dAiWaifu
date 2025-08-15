import express from 'express';
import cors from 'cors';
import 'dotenv/config';
import OpenAI from 'openai';

const app = express();
app.use(cors());
app.use(express.json());

const client = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });

app.post('/api/classify-emotion', async (req, res) => {
	try {
		const { text } = req.body || {};
		if (!text || !text.trim()) return res.json({ emotion: 'neutral' });

		const prompt = `Classify the dominant emotion in the following line as one of: happy, sad, angry, surprised, neutral. Reply with only the single word.
Text: "${text}"`;

		const completion = await client.chat.completions.create({
			model: 'gpt-4o-mini',
			messages: [
				{ role: 'system', content: 'You are a precise emotion classifier. Output exactly one word: happy, sad, angry, surprised, or neutral.' },
				{ role: 'user', content: prompt }
			],
			temperature: 0,
			max_tokens: 2
		});

		const raw = completion.choices?.[0]?.message?.content?.trim().toLowerCase() || 'neutral';
		let emotion = 'neutral';
		if (['happy','joy','smile'].includes(raw)) emotion = 'happy';
		else if (['sad'].includes(raw)) emotion = 'sad';
		else if (['angry','anger','mad'].includes(raw)) emotion = 'angry';
		else if (['surprised','surprise','shock','shocked','astonished','wow'].includes(raw)) emotion = 'surprised';
		res.json({ emotion });
	} catch (err) {
		console.error('Classification error:', err.message);
		res.status(500).json({ error: 'classification_failed' });
	}
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
	console.log(`Emotion server running at http://localhost:${PORT}`);
});

